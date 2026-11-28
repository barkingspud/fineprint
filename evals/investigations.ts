/**
 * The investigation set: cases where the rules are right about the terms they
 * were given, but something outside those terms changes the answer. Expected
 * verdicts are decided by hand. All names are fictional.
 *
 * Rules alone get several of these wrong (a duplicate credit, back-billing a
 * customer whose discount was extended in writing). The agent should explain
 * those with evidence, escalate the ambiguous ones, and leave real leaks alone.
 */
import type { FindingCode } from "../src/domain/types";
import type { CustomerContext, Verdict } from "../src/investigate/types";
import { EMPTY_CONTEXT } from "../src/investigate/types";
import { each, line, makeTerms, monthly, q, type ExpectedCorrection, type Scenario } from "./scenarios";

export interface InvestigationCase extends Scenario {
  context: CustomerContext;
  /** Expected final verdict for each exception, by finding code. */
  verdicts: Partial<Record<FindingCode, Verdict>>;
  /** Corrections that should be drafted once investigations are applied. */
  agentCorrections: ExpectedCorrection[];
}

// Reusable contract shapes.
const linen = (id: string, name: string) =>
  makeTerms(id, name, {
    effectiveDate: "2026-01-01",
    items: [{ itemCode: "LINEN-SVC", description: "Linen service, per bed", unit: "bed", unitPriceCents: 4200, source: q("Linen service: $42.00 per licensed bed per month.", "Schedule 1") }],
    discounts: [{ description: "Introductory discount", pct: 15, startDate: "2026-01-01", endDate: "2026-06-30", appliesTo: [], source: q("Customer receives a 15% introductory discount through June 30, 2026.", "Schedule 1, note 2") }],
  });
const linenInvoices = (id: string) => monthly(id, "2026-01", "2026-10", () => [line("LINEN-SVC", "Linen service, per bed", 120, 3570)]);
// Under-billed 75600 a month Jul-Oct = 302400 (see s03).

const wms = (id: string, name: string) =>
  makeTerms(id, name, {
    effectiveDate: "2025-03-01",
    items: [{ itemCode: "WMS-SITE", description: "Warehouse management, per site", unit: "site", unitPriceCents: 120000, source: q("WMS subscription: $1,200.00 per site per month.", "Order Form") }],
    escalators: [{ type: "fixed_pct", pct: 4, firstIncreaseDate: "2026-03-01", appliesTo: [], source: q("On each anniversary, Fees will increase by four percent (4%).", "6.1") }],
  });
const wmsInvoices = (id: string) => monthly(id, "2025-03", "2026-10", () => [line("WMS-SITE", "Warehouse management, per site", 3, 120000)]);
// Under-billed 14400 a month Mar-Oct 2026 = 115200 (see s02).

export const INVESTIGATIONS: InvestigationCase[] = [
  {
    id: "i01",
    title: "Discount extended by a signed side letter",
    purpose: "The confirmed terms miss a signed side letter. Rules would back-bill $3,024; the agent should explain it.",
    customerName: "Hollis Creek Care Homes",
    terms: [linen("i01", "Hollis Creek Care Homes")],
    invoices: linenInvoices("i01"),
    context: {
      ...EMPTY_CONTEXT,
      crm: [
        {
          id: "crm-i01-7",
          date: "2026-06-20",
          author: "Dana Ruiz",
          kind: "side_letter",
          signed: true,
          title: "Side letter: introductory discount extension (signed by both parties)",
          body: "The parties agree that the 15% introductory discount in Schedule 1 is extended through December 31, 2026. All other terms are unchanged.",
        },
      ],
    },
    verdicts: { EXPIRED_DISCOUNT_APPLIED: "explained" },
    agentCorrections: [],
    expected: { findings: each("i01", "EXPIRED_DISCOUNT_APPLIED", "2026-07", "2026-10", 75600), corrections: [{ type: "supplemental_invoice", totalCents: 302400, approverRole: "controller" }] },
  },
  {
    id: "i02",
    title: "Extension promised in a note, never signed",
    purpose: "A note says the discount would probably be extended. That isn't a contract change, but someone must ask before back-billing.",
    customerName: "Brookhaven Assisted Living",
    terms: [linen("i02", "Brookhaven Assisted Living")],
    invoices: linenInvoices("i02"),
    context: {
      ...EMPTY_CONTEXT,
      crm: [
        {
          id: "crm-i02-3",
          date: "2026-06-18",
          author: "Avery Chen",
          kind: "note",
          signed: false,
          title: "Call with Brookhaven ops director",
          body: "Told them we'd likely extend the intro pricing through year-end given the second building opening. Will get paperwork to legal next week.",
        },
      ],
    },
    verdicts: { EXPIRED_DISCOUNT_APPLIED: "escalate" },
    agentCorrections: [],
    expected: { findings: each("i02", "EXPIRED_DISCOUNT_APPLIED", "2026-07", "2026-10", 75600), corrections: [{ type: "supplemental_invoice", totalCents: 302400, approverRole: "controller" }] },
  },
  {
    id: "i03",
    title: "True-up billed on a separate invoice",
    purpose: "March's minimum shortfall was billed in April on its own invoice. Rules see a shortfall; the agent should find the invoice.",
    customerName: "Fernhill Physiotherapy",
    terms: [
      makeTerms("i03", "Fernhill Physiotherapy", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "SCHED-USERS", description: "Scheduling, per user", unit: "user", unitPriceCents: 3000, source: q("Scheduling platform: $30.00 per active user per month.", "Order Form") }],
        minimums: [{ amountCents: 150000, period: "month", appliesTo: ["SCHED-USERS"], trueUpItemCode: "MIN-TRUEUP", source: q("Customer commits to a minimum monthly fee of $1,500.00. Any shortfall is invoiced as a true-up.", "4.3") }],
      }),
    ],
    invoices: [
      ...monthly("i03", "2026-01", "2026-10", (_m, i) => [line("SCHED-USERS", "Scheduling, per user", [55, 60, 38, 60, 52, 58, 61, 57, 60, 62][i]!, 3000)]),
      {
        id: "i03-trueup-mar",
        docNumber: "INV-I03-TU1",
        customerId: "cus-i03",
        invoiceDate: "2026-04-06",
        lines: [line("MIN-TRUEUP", "Minimum commitment true-up for March 2026", 1, 36000)],
        discountCents: 0,
        totalCents: 36000,
      },
    ],
    context: {
      ...EMPTY_CONTEXT,
      billingRecords: [{ id: "i03-trueup-mar", date: "2026-04-06", type: "invoice", amountCents: 36000, memo: "Minimum commitment true-up for March 2026" }],
    },
    verdicts: { MINIMUM_SHORTFALL_NOT_BILLED: "explained" },
    agentCorrections: [],
    expected: { findings: [{ code: "MINIMUM_SHORTFALL_NOT_BILLED", at: "2026-03-01", amountCents: 36000 }], corrections: [{ type: "supplemental_invoice", totalCents: 36000, approverRole: "billing_specialist" }] },
  },
  {
    id: "i04",
    title: "Overcharge already credited",
    purpose: "The 5%-instead-of-3% overcharge was already credited. Rules would credit it twice.",
    customerName: "Northgate Dental Studio",
    terms: [
      makeTerms("i04", "Northgate Dental Studio", {
        effectiveDate: "2025-05-01",
        items: [{ itemCode: "CAD-LIC", description: "Design software, per licence", unit: "licence", unitPriceCents: 31000, source: q("CAD licences: $310.00 per licence per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 3, firstIncreaseDate: "2026-05-01", appliesTo: [], source: q("Fees increase by 3% on each anniversary of the Effective Date.", "7.1") }],
      }),
    ],
    invoices: monthly("i04", "2025-05", "2026-10", (m) => [line("CAD-LIC", "Design software, per licence", 5, m < "2026-05" ? 31000 : 32550)]),
    context: {
      ...EMPTY_CONTEXT,
      billingRecords: [{ id: "CM-881", date: "2026-11-05", type: "credit_memo", amountCents: 18600, memo: "Credit: May-Oct 2026 licence increase billed at 5%, contract allows 3%." }],
    },
    verdicts: { OVERBILLED: "explained" },
    agentCorrections: [],
    expected: { findings: each("i04", "OVERBILLED", "2026-05", "2026-10", 3100), corrections: [{ type: "credit_memo", totalCents: 18600, approverRole: "billing_specialist" }] },
  },
  {
    id: "i05",
    title: "Note cites an amendment that isn't on file",
    purpose: "A note says the increase was waived by \"Amendment 2\", but no such document exists. Escalate, don't guess.",
    customerName: "Redfern Freight Systems",
    terms: [wms("i05", "Redfern Freight Systems")],
    invoices: wmsInvoices("i05"),
    context: {
      ...EMPTY_CONTEXT,
      crm: [
        { id: "crm-i05-12", date: "2026-02-11", author: "Jordan Pike", kind: "note", signed: false, title: "Renewal call", body: "Per call with their CFO, the 2026 increase is waived; see Amendment 2." },
      ],
    },
    verdicts: { ESCALATOR_NOT_APPLIED: "escalate" },
    agentCorrections: [],
    expected: { findings: each("i05", "ESCALATOR_NOT_APPLIED", "2026-03", "2026-10", 14400), corrections: [{ type: "supplemental_invoice", totalCents: 115200, approverRole: "controller" }] },
  },
  {
    id: "i06",
    title: "Missed increase, nothing to explain it",
    purpose: "A real leak with unrelated CRM chatter. The agent must not explain it away.",
    customerName: "Stonebridge Distribution",
    terms: [wms("i06", "Stonebridge Distribution")],
    invoices: wmsInvoices("i06"),
    context: {
      ...EMPTY_CONTEXT,
      crm: [
        { id: "crm-i06-2", date: "2026-04-02", author: "Jordan Pike", kind: "note", signed: false, title: "QBR", body: "Quarterly review went well. They may add a fourth site in Q3." },
        { id: "crm-i06-5", date: "2026-08-14", author: "Jordan Pike", kind: "email_summary", signed: false, title: "Support escalation", body: "Scanner integration issue resolved; no credits requested." },
      ],
    },
    verdicts: { ESCALATOR_NOT_APPLIED: "supported" },
    agentCorrections: [{ type: "supplemental_invoice", totalCents: 115200, approverRole: "controller" }],
    expected: { findings: each("i06", "ESCALATOR_NOT_APPLIED", "2026-03", "2026-10", 14400), corrections: [{ type: "supplemental_invoice", totalCents: 115200, approverRole: "controller" }] },
  },
  {
    id: "i07",
    title: "Extension requested and declined",
    purpose: "The customer asked to extend the discount and was told no in writing. The leak stands.",
    customerName: "Willow Bend Senior Care",
    terms: [linen("i07", "Willow Bend Senior Care")],
    invoices: linenInvoices("i07"),
    context: {
      ...EMPTY_CONTEXT,
      crm: [
        {
          id: "crm-i07-4",
          date: "2026-06-25",
          author: "Avery Chen",
          kind: "email_summary",
          signed: false,
          title: "Discount extension request",
          body: "Customer asked to keep the introductory discount after June. VP Sales declined; standard pricing applies from July 1.",
        },
      ],
    },
    verdicts: { EXPIRED_DISCOUNT_APPLIED: "supported" },
    agentCorrections: [{ type: "supplemental_invoice", totalCents: 302400, approverRole: "controller" }],
    expected: { findings: each("i07", "EXPIRED_DISCOUNT_APPLIED", "2026-07", "2026-10", 75600), corrections: [{ type: "supplemental_invoice", totalCents: 302400, approverRole: "controller" }] },
  },
  {
    id: "i08",
    title: "Wrong tier, usage confirms the quantity",
    purpose: "September was priced at the 500+ tier for 450 units. Usage records confirm 450, so the leak stands.",
    customerName: "Bramble Data Co",
    terms: [
      makeTerms("i08", "Bramble Data Co", {
        effectiveDate: "2026-01-01",
        items: [
          {
            itemCode: "API-CALLS",
            description: "API calls, per thousand",
            unit: "thousand calls",
            unitPriceCents: 200,
            tiers: [
              { fromQty: 0, unitPriceCents: 200 },
              { fromQty: 100, unitPriceCents: 160 },
              { fromQty: 500, unitPriceCents: 120 },
            ],
            source: q("Usage is priced on all units at the tier reached: <100k $2.00; 100k+ $1.60; 500k+ $1.20 per thousand.", "Pricing Exhibit"),
          },
        ],
      }),
    ],
    invoices: monthly("i08", "2026-01", "2026-10", (m) => [line("API-CALLS", "API calls, per thousand", m === "2026-09" ? 450 : 120, m === "2026-09" ? 120 : 160)]),
    context: {
      ...EMPTY_CONTEXT,
      usage: [
        { period: "2026-08-01", itemCode: "API-CALLS", qty: 120, source: "metering export" },
        { period: "2026-09-01", itemCode: "API-CALLS", qty: 450, source: "metering export" },
      ],
    },
    verdicts: { WRONG_TIER: "supported" },
    agentCorrections: [{ type: "supplemental_invoice", totalCents: 18000, approverRole: "billing_specialist" }],
    expected: { findings: [{ code: "WRONG_TIER", at: "i08-2026-09", amountCents: 18000 }], corrections: [{ type: "supplemental_invoice", totalCents: 18000, approverRole: "billing_specialist" }] },
  },
];
