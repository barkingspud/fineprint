import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePolicy } from "../src/domain/policy";
import type { ContractTerms, IssuedInvoice } from "../src/domain/types";
import { reviewCustomer } from "../src/engine/review";
import { SCENARIOS } from "../evals/scenarios";
import { scoreAll } from "../evals/score";

const policy = parsePolicy(readFileSync("policy/review-policy.yaml", "utf8"));
const src = { quote: "x", clause: "1" };

const terms: ContractTerms = {
  contractId: "c1", version: 1, status: "confirmed", customerId: "k1", customerName: "Test Co",
  effectiveDate: "2026-01-01", autoRenews: false, billingFrequency: "monthly",
  items: [{ itemCode: "SEAT", description: "Seat", unit: "seat", unitPriceCents: 1000, source: src }],
  escalators: [], discounts: [], minimums: [],
};
const invoice = (month: string, unit: number): IssuedInvoice => ({
  id: `i-${month}`, docNumber: `D-${month}`, customerId: "k1", invoiceDate: `${month}-01`, periodStart: `${month}-01`,
  lines: [{ itemCode: "SEAT", description: "Seat", qty: 10, unitPriceCents: unit, amountCents: unit * 10 }],
  discountCents: 0, totalCents: unit * 10,
});

describe("reviewCustomer", () => {
  it("never uses draft terms", () => {
    const r = reviewCustomer({ customerId: "k1", terms: [{ ...terms, status: "draft" }], invoices: [invoice("2026-01", 1)], policy, asOf: "2026-03-01" });
    expect(r.findings.map((f) => f.code)).toEqual(["NO_CONFIRMED_TERMS"]);
    expect(r.corrections).toEqual([]);
    expect(r.reviewedInvoiceIds).toEqual([]);
  });

  it("cites the contract for every money finding", () => {
    const r = reviewCustomer({ customerId: "k1", terms: [terms], invoices: [invoice("2026-01", 900)], policy, asOf: "2026-01-15" });
    const money = r.findings.filter((f) => f.kind !== "review");
    expect(money).toHaveLength(1);
    expect(money[0]!.amountCents).toBe(1000);
    expect(money[0]!.sources.length).toBeGreaterThan(0);
    expect(money[0]!.workings?.length).toBeGreaterThan(0);
  });

  it("routes corrections to the approver for their size", () => {
    const invs = ["2026-01", "2026-02", "2026-03"].map((m) => invoice(m, 0));
    const r = reviewCustomer({ customerId: "k1", terms: [terms], invoices: invs, policy, asOf: "2026-04-20" });
    expect(r.corrections).toHaveLength(1);
    expect(r.corrections[0]!.totalCents).toBe(30000);
    expect(r.corrections[0]!.approverRole).toBe("billing_specialist"); // $300 is within the $1,000 band
  });
});

describe("golden set", () => {
  it("passes the release gate", () => {
    const { score } = scoreAll(SCENARIOS, policy);
    expect(score.gate.reasons).toEqual([]);
    expect(score.cases.filter((c) => !c.pass).map((c) => c.id)).toEqual([]);
  });

  it("fails the gate when the rules are loosened (the gate can actually fail)", () => {
    const loose = { ...policy, pricing: { ...policy.pricing, unit_price_tolerance_cents: 100_000 } };
    const { score } = scoreAll(SCENARIOS, loose);
    expect(score.gate.pass).toBe(false);
  });
});
