import { describe, expect, it } from "vitest";
import { toContractTerms } from "../src/extract/extract";
import type { DraftTerms } from "../src/extract/schema";
import { canonical, checkDraft } from "../src/extract/verify";
import { contractCases } from "../evals/contracts";
import { SCENARIOS } from "../evals/scenarios";
import { compareTerms } from "../evals/score-extraction";

/** What a perfect reading of a golden contract would return. */
function perfectDraft(t: ReturnType<typeof contractCases>[number]["expected"]): DraftTerms {
  const q = (s: { quote: string; clause?: string }) => ({ quote: s.quote, clause: s.clause ?? null });
  const desc = (codes: string[]) => codes.map((c) => t.items.find((i) => i.itemCode === c)!.description);
  return {
    customerName: t.customerName,
    effectiveDate: t.effectiveDate,
    endDate: t.endDate ?? null,
    autoRenews: t.autoRenews,
    billingFrequency: t.billingFrequency,
    items: t.items.map((i) => ({
      ...q(i.source), description: i.description, proposedItemCode: i.itemCode, unit: i.unit,
      unitPrice: i.unitPriceCents / 100, tiers: (i.tiers ?? []).map((x) => ({ fromQty: x.fromQty, unitPrice: x.unitPriceCents / 100 })),
    })),
    escalators: t.escalators.map((e) => ({ ...q(e.source), pct: e.pct, firstIncreaseDate: e.firstIncreaseDate, appliesToDescriptions: desc(e.appliesTo) })),
    discounts: t.discounts.map((d) => ({ ...q(d.source), description: d.description, pct: d.pct, startDate: d.startDate, endDate: d.endDate, appliesToDescriptions: desc(d.appliesTo) })),
    minimums: t.minimums.map((m) => ({ ...q(m.source), amount: m.amountCents / 100, period: m.period, appliesToDescriptions: desc(m.appliesTo) })),
    unresolved: [],
  };
}

describe("quote verification", () => {
  it("ignores wrapping, curly quotes and case", () => {
    expect(canonical("Fees  increase\nby “3%”")).toBe(canonical('fees increase by "3%"'));
  });

  it("flags a quote that isn't in the document", () => {
    const c = contractCases(SCENARIOS)[0]!;
    const draft = perfectDraft(c.expected);
    draft.escalators[0]!.quote = "Fees increase by 7% every year.";
    const check = checkDraft(c.documents.map((d) => d.text).join("\n"), draft);
    expect(check.quotes.find((x) => x.path === "escalators[0]")!.found).toBe(false);
    expect(check.problems.some((p) => p.includes("isn't in the contract"))).toBe(true);
  });
});

describe("golden contracts", () => {
  const cases = contractCases(SCENARIOS);

  it("covers every scenario with confirmed terms", () => {
    expect(cases).toHaveLength(SCENARIOS.length - 1);
  });

  it.each(cases.map((c) => [c.scenarioId, c] as const))("%s: a perfect reading verifies and round-trips", (_id, c) => {
    const draft = perfectDraft(c.expected);
    const check = checkDraft(c.documents.map((d) => d.text).join("\n"), draft);
    expect(check.quotes.every((x) => x.found)).toBe(true);
    const terms = toContractTerms(draft, c.expected, 1);
    expect(terms.status).toBe("draft");
    expect(compareTerms(c.expected, terms).filter((f) => !f.ok)).toEqual([]);
  });
});
