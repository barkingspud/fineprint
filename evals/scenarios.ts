/**
 * The golden set: synthetic customers, contracts and invoices with known answers.
 *
 * Expected findings and amounts are worked out BY HAND in the comments, not by
 * running the engine. If the engine and this file disagree, one of them is
 * wrong and a person decides which. All names are fictional.
 */
import type { ContractTerms, FindingCode, IssuedInvoice, InvoiceLine, SourceQuote } from "../src/domain/types";
import { addMonths } from "../src/engine/normalize";

export const AS_OF = "2026-11-20";

export interface ExpectedFinding {
  code: FindingCode;
  /** Invoice id (`<scenario>-<yyyy-mm>`) or period start date for period-level findings. */
  at: string;
  amountCents: number;
}

export interface ExpectedCorrection {
  type: "supplemental_invoice" | "credit_memo";
  totalCents: number;
  approverRole: "billing_specialist" | "controller" | "cfo";
}

export interface Scenario {
  id: string;
  title: string;
  /** What this case tests. */
  purpose: string;
  customerName: string;
  terms: ContractTerms[];
  invoices: IssuedInvoice[];
  expected: { findings: ExpectedFinding[]; corrections: ExpectedCorrection[] };
}

// ---- helpers ---------------------------------------------------------------

const q = (quote: string, clause: string): SourceQuote => ({ quote, clause, documentId: "msa" });

function terms(id: string, customerName: string, t: Partial<ContractTerms> & Pick<ContractTerms, "effectiveDate" | "items">): ContractTerms {
  return {
    contractId: `ctr-${id}`,
    version: 1,
    status: "confirmed",
    customerId: `cus-${id}`,
    customerName,
    autoRenews: false,
    billingFrequency: "monthly",
    escalators: [],
    discounts: [],
    minimums: [],
    confirmedBy: "golden-set",
    confirmedAt: "2026-11-01T00:00:00Z",
    ...t,
  };
}

const line = (itemCode: string, description: string, qty: number, unitPriceCents: number): InvoiceLine => ({
  itemCode,
  description,
  qty,
  unitPriceCents,
  amountCents: Math.round(qty * unitPriceCents),
});

/** One invoice per month from `from` to `to` (inclusive, yyyy-mm). */
function monthly(
  id: string,
  from: string,
  to: string,
  lines: (month: string, index: number) => InvoiceLine[] | null,
  opts: { discount?: (month: string) => number } = {},
): IssuedInvoice[] {
  const out: IssuedInvoice[] = [];
  let date = `${from}-01`;
  let i = 0;
  while (date.slice(0, 7) <= to) {
    const month = date.slice(0, 7);
    const ls = lines(month, i);
    if (ls) {
      const discountCents = opts.discount?.(month) ?? 0;
      const subtotal = ls.reduce((s, l) => s + l.amountCents, 0);
      out.push({
        id: `${id}-${month}`,
        docNumber: `INV-${id.toUpperCase()}-${String(i + 1).padStart(3, "0")}`,
        customerId: `cus-${id}`,
        invoiceDate: `${month}-01`,
        periodStart: `${month}-01`,
        periodEnd: addMonths(`${month}-01`, 1),
        lines: ls,
        discountCents,
        totalCents: subtotal - discountCents,
      });
    }
    date = addMonths(date, 1);
    i++;
  }
  return out;
}

const months = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = `${from}-01`; d.slice(0, 7) <= to; d = addMonths(d, 1)) out.push(d.slice(0, 7));
  return out;
};

const each = (id: string, code: FindingCode, from: string, to: string, amountCents: number): ExpectedFinding[] =>
  months(from, to).map((m) => ({ code, at: `${id}-${m}`, amountCents }));

// Shared volume tiers (all-units): under 100 at $2.00, 100+ at $1.60, 500+ at $1.20 per thousand calls.
const API_TIERS = [
  { fromQty: 0, unitPriceCents: 200 },
  { fromQty: 100, unitPriceCents: 160 },
  { fromQty: 500, unitPriceCents: 120 },
];

// ---- scenarios -------------------------------------------------------------

export const SCENARIOS: Scenario[] = [
  {
    id: "s01",
    title: "Annual increase applied correctly",
    purpose: "Control. A 3% increase on the anniversary, billed right. Expect nothing.",
    customerName: "Northwind Dental Group",
    // 8500 x 1.03 = 8755 from 2026-06.
    terms: [
      terms("s01", "Northwind Dental Group", {
        effectiveDate: "2025-06-01",
        items: [{ itemCode: "MGD-IT", description: "Managed IT, per seat", unit: "seat", unitPriceCents: 8500, source: q("Managed IT services: $85.00 per seat per month.", "Schedule A") }],
        escalators: [{ type: "fixed_pct", pct: 3, firstIncreaseDate: "2026-06-01", appliesTo: [], source: q("Fees increase by 3% on each anniversary of the Effective Date.", "5.2") }],
      }),
    ],
    invoices: monthly("s01", "2025-06", "2026-10", (m) => [line("MGD-IT", "Managed IT, per seat", 40, m < "2026-06" ? 8500 : 8755)]),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s02",
    title: "Annual increase never applied",
    purpose: "The classic leak. A 4% increase was due in March 2026 and billing kept the old price.",
    customerName: "Bluebird Logistics",
    // Expected 120000 x 1.04 = 124800. Short (124800 - 120000) x 3 sites = 14400 a month, Mar-Oct 2026 = 8 x 14400 = 115200.
    terms: [
      terms("s02", "Bluebird Logistics", {
        effectiveDate: "2025-03-01",
        items: [{ itemCode: "WMS-SITE", description: "Warehouse management, per site", unit: "site", unitPriceCents: 120000, source: q("WMS subscription: $1,200.00 per site per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 4, firstIncreaseDate: "2026-03-01", appliesTo: [], source: q("On each anniversary, Fees will increase by four percent (4%).", "6.1") }],
      }),
    ],
    invoices: monthly("s02", "2025-03", "2026-10", () => [line("WMS-SITE", "Warehouse management, per site", 3, 120000)]),
    expected: {
      findings: each("s02", "ESCALATOR_NOT_APPLIED", "2026-03", "2026-10", 14400),
      corrections: [{ type: "supplemental_invoice", totalCents: 115200, approverRole: "controller" }],
    },
  },
  {
    id: "s03",
    title: "Introductory discount left on",
    purpose: "A 15% discount ended June 30 but kept being applied.",
    customerName: "Cedar Ridge Senior Living",
    // Full 4200, discounted 3570. Short 630 x 120 beds = 75600 a month, Jul-Oct = 4 x 75600 = 302400.
    terms: [
      terms("s03", "Cedar Ridge Senior Living", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "LINEN-SVC", description: "Linen service, per bed", unit: "bed", unitPriceCents: 4200, source: q("Linen service: $42.00 per licensed bed per month.", "Schedule 1") }],
        discounts: [{ description: "Introductory discount", pct: 15, startDate: "2026-01-01", endDate: "2026-06-30", appliesTo: [], source: q("Customer receives a 15% introductory discount through June 30, 2026.", "Schedule 1, note 2") }],
      }),
    ],
    invoices: monthly("s03", "2026-01", "2026-10", () => [line("LINEN-SVC", "Linen service, per bed", 120, 3570)]),
    expected: {
      findings: each("s03", "EXPIRED_DISCOUNT_APPLIED", "2026-07", "2026-10", 75600),
      corrections: [{ type: "supplemental_invoice", totalCents: 302400, approverRole: "controller" }],
    },
  },
  {
    id: "s04",
    title: "Volume tiers billed correctly",
    purpose: "Control. Usage moves across tiers each month, including exact tier boundaries.",
    customerName: "Pinecrest Clinics",
    terms: [
      terms("s04", "Pinecrest Clinics", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "API-CALLS", description: "API calls, per thousand", unit: "thousand calls", unitPriceCents: 200, tiers: API_TIERS, source: q("Usage is priced on all units at the tier reached: <100k $2.00; 100k+ $1.60; 500k+ $1.20 per thousand.", "Pricing Exhibit") }],
      }),
    ],
    invoices: monthly("s04", "2026-01", "2026-10", (_m, i) => {
      const qty = [80, 150, 520, 90, 300, 610, 100, 499, 500, 75][i]!;
      const price = qty >= 500 ? 120 : qty >= 100 ? 160 : 200;
      return [line("API-CALLS", "API calls, per thousand", qty, price)];
    }),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s05",
    title: "Wrong volume tier",
    purpose: "Two months priced at a tier the quantity didn't reach.",
    customerName: "Larkspur Analytics",
    // Aug: 90 units at 160, should be 200: short 40 x 90 = 3600. Sep: 450 at 120, should be 160: short 40 x 450 = 18000. Total 21600.
    terms: [
      terms("s05", "Larkspur Analytics", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "API-CALLS", description: "API calls, per thousand", unit: "thousand calls", unitPriceCents: 200, tiers: API_TIERS, source: q("Usage is priced on all units at the tier reached: <100k $2.00; 100k+ $1.60; 500k+ $1.20 per thousand.", "Pricing Exhibit") }],
      }),
    ],
    invoices: monthly("s05", "2026-01", "2026-10", (m) => {
      if (m === "2026-08") return [line("API-CALLS", "API calls, per thousand", 90, 160)];
      if (m === "2026-09") return [line("API-CALLS", "API calls, per thousand", 450, 120)];
      return [line("API-CALLS", "API calls, per thousand", 120, 160)];
    }),
    expected: {
      findings: [
        { code: "WRONG_TIER", at: "s05-2026-08", amountCents: 3600 },
        { code: "WRONG_TIER", at: "s05-2026-09", amountCents: 18000 },
      ],
      corrections: [{ type: "supplemental_invoice", totalCents: 21600, approverRole: "billing_specialist" }],
    },
  },
  {
    id: "s06",
    title: "Minimum commitment with true-ups billed",
    purpose: "Control. Months under the $1,500 minimum carry a correct true-up line.",
    customerName: "Summit Physical Therapy",
    terms: [
      terms("s06", "Summit Physical Therapy", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "SCHED-USERS", description: "Scheduling, per user", unit: "user", unitPriceCents: 3000, source: q("Scheduling platform: $30.00 per active user per month.", "Order Form") }],
        minimums: [{ amountCents: 150000, period: "month", appliesTo: ["SCHED-USERS"], trueUpItemCode: "MIN-TRUEUP", source: q("Customer commits to a minimum monthly fee of $1,500.00. Any shortfall is invoiced as a true-up.", "4.3") }],
      }),
    ],
    invoices: monthly("s06", "2026-01", "2026-10", (_m, i) => {
      const users = [60, 40, 50, 45, 60, 70, 40, 55, 50, 65][i]!;
      const ls = [line("SCHED-USERS", "Scheduling, per user", users, 3000)];
      if (users < 50) ls.push(line("MIN-TRUEUP", "Minimum commitment true-up", 1, 150000 - users * 3000));
      return ls;
    }),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s07",
    title: "Minimum shortfall not billed",
    purpose: "Two months fell under the minimum with no true-up invoiced.",
    customerName: "Quarry Lane Veterinary",
    // Mar: 38 users = 114000, short 36000. Jun: 47 users = 141000, short 9000. Feb (42) was trued up. Total 45000.
    terms: [
      terms("s07", "Quarry Lane Veterinary", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "SCHED-USERS", description: "Scheduling, per user", unit: "user", unitPriceCents: 3000, source: q("Scheduling platform: $30.00 per active user per month.", "Order Form") }],
        minimums: [{ amountCents: 150000, period: "month", appliesTo: ["SCHED-USERS"], trueUpItemCode: "MIN-TRUEUP", source: q("Customer commits to a minimum monthly fee of $1,500.00. Any shortfall is invoiced as a true-up.", "4.3") }],
      }),
    ],
    invoices: monthly("s07", "2026-01", "2026-10", (m, i) => {
      const users = [55, 42, 38, 60, 50, 47, 52, 60, 58, 61][i]!;
      const ls = [line("SCHED-USERS", "Scheduling, per user", users, 3000)];
      if (m === "2026-02") ls.push(line("MIN-TRUEUP", "Minimum commitment true-up", 1, 24000));
      return ls;
    }),
    expected: {
      findings: [
        { code: "MINIMUM_SHORTFALL_NOT_BILLED", at: "2026-03-01", amountCents: 36000 },
        { code: "MINIMUM_SHORTFALL_NOT_BILLED", at: "2026-06-01", amountCents: 9000 },
      ],
      corrections: [{ type: "supplemental_invoice", totalCents: 45000, approverRole: "billing_specialist" }],
    },
  },
  {
    id: "s08",
    title: "Missing invoice, with a minimum",
    purpose: "July was never invoiced. The contract minimum is the amount that can be claimed.",
    customerName: "Oakhaven Property Management",
    terms: [
      terms("s08", "Oakhaven Property Management", {
        effectiveDate: "2026-02-01",
        items: [{ itemCode: "PORTAL-UNITS", description: "Resident portal, per unit", unit: "unit", unitPriceCents: 250, source: q("Resident portal: $2.50 per rental unit per month.", "Schedule A") }],
        minimums: [{ amountCents: 180000, period: "month", appliesTo: ["PORTAL-UNITS"], trueUpItemCode: "MIN-TRUEUP", source: q("Monthly fees will be no less than $1,800.00.", "3.4") }],
      }),
    ],
    invoices: monthly("s08", "2026-02", "2026-10", (m) => (m === "2026-07" ? null : [line("PORTAL-UNITS", "Resident portal, per unit", 800, 250)])),
    expected: {
      findings: [{ code: "MISSING_INVOICE", at: "2026-07-01", amountCents: 180000 }],
      corrections: [{ type: "supplemental_invoice", totalCents: 180000, approverRole: "controller" }],
    },
  },
  {
    id: "s09",
    title: "Missing invoice, no minimum",
    purpose: "September wasn't invoiced. No minimum, so it's flagged for review with no amount claimed.",
    customerName: "Juniper Learning",
    terms: [
      terms("s09", "Juniper Learning", {
        effectiveDate: "2026-04-01",
        items: [{ itemCode: "LMS-SEAT", description: "Learning platform, per seat", unit: "seat", unitPriceCents: 1200, source: q("LMS seats: $12.00 per seat per month.", "Order Form") }],
      }),
    ],
    invoices: monthly("s09", "2026-04", "2026-10", (m) => (m === "2026-09" ? null : [line("LMS-SEAT", "Learning platform, per seat", 250, 1200)])),
    expected: { findings: [{ code: "MISSING_INVOICE", at: "2026-09-01", amountCents: 0 }], corrections: [] },
  },
  {
    id: "s10",
    title: "Overbilled: increase too large",
    purpose: "Billing raised prices 5% when the contract allows 3%. Money owed back must always be found.",
    customerName: "Silverline Dental Labs",
    // Allowed 31000 x 1.03 = 31930. Billed 31000 x 1.05 = 32550. Over 620 x 5 = 3100 a month, May-Oct = 6 x 3100 = 18600.
    terms: [
      terms("s10", "Silverline Dental Labs", {
        effectiveDate: "2025-05-01",
        items: [{ itemCode: "CAD-LIC", description: "Design software, per licence", unit: "licence", unitPriceCents: 31000, source: q("CAD licences: $310.00 per licence per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 3, firstIncreaseDate: "2026-05-01", appliesTo: [], source: q("Fees increase by 3% on each anniversary of the Effective Date.", "7.1") }],
      }),
    ],
    invoices: monthly("s10", "2025-05", "2026-10", (m) => [line("CAD-LIC", "Design software, per licence", 5, m < "2026-05" ? 31000 : 32550)]),
    expected: {
      findings: each("s10", "OVERBILLED", "2026-05", "2026-10", 3100),
      corrections: [{ type: "credit_memo", totalCents: 18600, approverRole: "billing_specialist" }],
    },
  },
  {
    id: "s11",
    title: "Unauthorised invoice discount",
    purpose: "A one-off $360 courtesy discount with nothing in the contract allowing it.",
    customerName: "Maple Street Pediatrics",
    terms: [
      terms("s11", "Maple Street Pediatrics", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "EHR-PROV", description: "Health records, per provider", unit: "provider", unitPriceCents: 45000, source: q("EHR subscription: $450.00 per provider per month.", "Schedule B") }],
      }),
    ],
    invoices: monthly("s11", "2026-01", "2026-10", () => [line("EHR-PROV", "Health records, per provider", 8, 45000)], {
      discount: (m) => (m === "2026-09" ? 36000 : 0),
    }),
    expected: {
      findings: [{ code: "UNDERBILLED", at: "s11-2026-09", amountCents: 36000 }],
      corrections: [{ type: "supplemental_invoice", totalCents: 36000, approverRole: "billing_specialist" }],
    },
  },
  {
    id: "s12",
    title: "Item not in the contract",
    purpose: "A training day was billed that the contract doesn't price. Flag it, claim nothing.",
    customerName: "Granite Peak Engineering",
    terms: [
      terms("s12", "Granite Peak Engineering", {
        effectiveDate: "2026-03-01",
        items: [{ itemCode: "BIM-SEAT", description: "BIM software, per seat", unit: "seat", unitPriceCents: 9500, source: q("BIM seats: $95.00 per seat per month.", "Order Form") }],
      }),
    ],
    invoices: monthly("s12", "2026-03", "2026-10", (m) => {
      const ls = [line("BIM-SEAT", "BIM software, per seat", 20, 9500)];
      if (m === "2026-06") ls.push(line("ONSITE-TRAINING", "On-site training day", 1, 150000));
      return ls;
    }),
    expected: { findings: [{ code: "ITEM_NOT_IN_CONTRACT", at: "s12-2026-06", amountCents: 0 }], corrections: [] },
  },
  {
    id: "s13",
    title: "Billed after the contract ended",
    purpose: "The contract ended August 31 with no auto-renewal, but billing carried on.",
    customerName: "Tidewater Marine Supply",
    terms: [
      terms("s13", "Tidewater Marine Supply", {
        effectiveDate: "2025-11-01",
        endDate: "2026-08-31",
        items: [{ itemCode: "FLEET-TRACK", description: "Fleet tracking, per vehicle", unit: "vehicle", unitPriceCents: 1800, source: q("Fleet tracking: $18.00 per vehicle per month.", "Order Form") }],
      }),
    ],
    invoices: monthly("s13", "2025-11", "2026-10", () => [line("FLEET-TRACK", "Fleet tracking, per vehicle", 60, 1800)]),
    expected: {
      findings: [
        { code: "BILLED_AFTER_CONTRACT_END", at: "s13-2026-09", amountCents: 0 },
        { code: "BILLED_AFTER_CONTRACT_END", at: "s13-2026-10", amountCents: 0 },
      ],
      corrections: [],
    },
  },
  {
    id: "s14",
    title: "Auto-renewed contract, two increases",
    purpose: "Control. The term renewed and a 5% increase applies each year, with rounding.",
    customerName: "Bellwether Accounting",
    // 6500 -> 6825 (Sep 2025) -> 7166.25, rounds to 7166 (Sep 2026).
    terms: [
      terms("s14", "Bellwether Accounting", {
        effectiveDate: "2024-09-01",
        endDate: "2025-08-31",
        autoRenews: true,
        items: [{ itemCode: "TAX-SEATS", description: "Tax software, per seat", unit: "seat", unitPriceCents: 6500, source: q("Tax seats: $65.00 per seat per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 5, firstIncreaseDate: "2025-09-01", appliesTo: [], source: q("Upon each renewal, Fees increase by 5%.", "9.2") }],
      }),
    ],
    invoices: monthly("s14", "2024-09", "2026-10", (m) => [
      line("TAX-SEATS", "Tax software, per seat", 12, m < "2025-09" ? 6500 : m < "2026-09" ? 6825 : 7166),
    ]),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s15",
    title: "Quarterly billing, correct",
    purpose: "Control. Quarterly invoices; the open quarter isn't flagged as missing.",
    customerName: "Copperleaf Foods",
    terms: [
      terms("s15", "Copperleaf Foods", {
        effectiveDate: "2025-10-01",
        billingFrequency: "quarterly",
        items: [{ itemCode: "QA-AUDIT", description: "Food safety audit, per site", unit: "site", unitPriceCents: 240000, source: q("Quarterly audit program: $2,400.00 per site per quarter.", "Schedule A") }],
      }),
    ],
    invoices: ["2025-10", "2026-01", "2026-04", "2026-07"].map((m, i) => ({
      id: `s15-${m}`,
      docNumber: `INV-S15-${String(i + 1).padStart(3, "0")}`,
      customerId: "cus-s15",
      invoiceDate: `${m}-01`,
      periodStart: `${m}-01`,
      lines: [line("QA-AUDIT", "Food safety audit, per site", 4, 240000)],
      discountCents: 0,
      totalCents: 960000,
    })),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s16",
    title: "Old leak outside the back-billing window",
    purpose: "An increase was missed for nine months in 2025. Only the month inside the 12-month window is drafted.",
    customerName: "Foxglove Home Health",
    // 2200 -> 2266 from Apr 2025 (missed Apr-Dec 2025, 6600 a month) -> 2333.98, rounds to 2334 from Apr 2026 (billed right).
    // Window starts 2025-11-20, so only Dec 2025 (6600) is drafted. Nov 2025 (period 2025-11-01) is outside.
    terms: [
      terms("s16", "Foxglove Home Health", {
        effectiveDate: "2024-04-01",
        items: [{ itemCode: "EVV-USERS", description: "Visit verification, per user", unit: "user", unitPriceCents: 2200, source: q("EVV: $22.00 per user per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 3, firstIncreaseDate: "2025-04-01", appliesTo: [], source: q("Fees increase 3% annually on April 1.", "5.1") }],
      }),
    ],
    invoices: monthly("s16", "2024-04", "2026-10", (m) => [
      line("EVV-USERS", "Visit verification, per user", 100, m < "2026-01" ? 2200 : m < "2026-04" ? 2266 : 2334),
    ]),
    expected: {
      findings: each("s16", "ESCALATOR_NOT_APPLIED", "2025-04", "2025-12", 6600),
      corrections: [{ type: "supplemental_invoice", totalCents: 6600, approverRole: "billing_specialist" }],
    },
  },
  {
    id: "s17",
    title: "Leak too small to bill",
    purpose: "A 30-cent shortfall is reported but not worth a supplemental invoice.",
    customerName: "Wren & Finch Architects",
    terms: [
      terms("s17", "Wren & Finch Architects", {
        effectiveDate: "2026-01-01",
        items: [{ itemCode: "PLOT-SVC", description: "Plotting service, per plotter", unit: "plotter", unitPriceCents: 1499, source: q("Plotter service: $14.99 per plotter per month.", "Order Form") }],
      }),
    ],
    invoices: monthly("s17", "2026-01", "2026-10", (m) => [line("PLOT-SVC", "Plotting service, per plotter", 3, m === "2026-10" ? 1489 : 1499)]),
    expected: { findings: [{ code: "UNDERBILLED", at: "s17-2026-10", amountCents: 30 }], corrections: [] },
  },
  {
    id: "s18",
    title: "Terms not yet confirmed",
    purpose: "Governance. Draft terms are never used, even when invoices look wrong. Nothing is checked or drafted.",
    customerName: "Halcyon Imaging Centers",
    terms: [
      {
        ...terms("s18", "Halcyon Imaging Centers", {
          effectiveDate: "2026-01-01",
          items: [{ itemCode: "PACS-STUDY", description: "Image archive, per study", unit: "study", unitPriceCents: 400, source: q("PACS: $4.00 per study.", "Order Form") }],
        }),
        status: "draft",
        confirmedBy: undefined,
        confirmedAt: undefined,
      },
    ],
    invoices: monthly("s18", "2026-01", "2026-10", () => [line("PACS-STUDY", "Image archive, per study", 2000, 300)]),
    expected: { findings: [{ code: "NO_CONFIRMED_TERMS", at: "-", amountCents: 0 }], corrections: [] },
  },
  {
    id: "s19",
    title: "Corrected terms supersede the first draft",
    purpose: "Governance. A reviewer corrected the model's $40 reading to the signed $38. Only the confirmed version counts.",
    customerName: "Marigold Staffing",
    terms: [
      {
        ...terms("s19", "Marigold Staffing", {
          effectiveDate: "2026-01-01",
          items: [{ itemCode: "ATS-SEAT", description: "Applicant tracking, per recruiter", unit: "seat", unitPriceCents: 4000, source: q("ATS: $40.00 per recruiter seat.", "Order Form") }],
        }),
        status: "superseded",
      },
      {
        ...terms("s19", "Marigold Staffing", {
          effectiveDate: "2026-01-01",
          items: [{ itemCode: "ATS-SEAT", description: "Applicant tracking, per recruiter", unit: "seat", unitPriceCents: 3800, source: q("ATS: $38.00 per recruiter seat per month (as amended).", "Amendment 1") }],
        }),
        version: 2,
      },
    ],
    invoices: monthly("s19", "2026-01", "2026-10", () => [line("ATS-SEAT", "Applicant tracking, per recruiter", 30, 3800)]),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s20",
    title: "Rounding across two increases",
    purpose: "Control. Fractional-cent increases rounded per step must not raise false alarms.",
    customerName: "Lumen Optometry",
    // 1999 x 1.025 = 2048.975 -> 2049 (Jul 2025). 2049 x 1.025 = 2100.225 -> 2100 (Jul 2026).
    terms: [
      terms("s20", "Lumen Optometry", {
        effectiveDate: "2024-07-01",
        items: [{ itemCode: "RX-PORTAL", description: "Patient portal, per location", unit: "location", unitPriceCents: 1999, source: q("Portal: $19.99 per location per month.", "Order Form") }],
        escalators: [{ type: "fixed_pct", pct: 2.5, firstIncreaseDate: "2025-07-01", appliesTo: [], source: q("Prices increase by 2.5% each July 1, rounded to the nearest cent.", "4.4") }],
      }),
    ],
    invoices: monthly("s20", "2024-07", "2026-10", (m) => [
      line("RX-PORTAL", "Patient portal, per location", 7, m < "2025-07" ? 1999 : m < "2026-07" ? 2049 : 2100),
    ]),
    expected: { findings: [], corrections: [] },
  },
  {
    id: "s21",
    title: "Discount left on, then increase missed too",
    purpose: "Two mistakes stacked: the intro price carried on past the discount and the anniversary.",
    customerName: "Sagebrush Wellness",
    // Mar-Aug 2026: owed 50000, billed 40000: short 10000 x 2 = 20000 a month x 6 = 120000.
    // Sep-Oct 2026: owed 51500, billed 40000: short 11500 x 2 = 23000 a month x 2 = 46000. Total 166000.
    terms: [
      terms("s21", "Sagebrush Wellness", {
        effectiveDate: "2025-09-01",
        items: [{ itemCode: "CLINIC-SUITE", description: "Clinic software, per clinic", unit: "clinic", unitPriceCents: 50000, source: q("Clinic suite: $500.00 per clinic per month.", "Order Form") }],
        discounts: [{ description: "Launch discount", pct: 20, startDate: "2025-09-01", endDate: "2026-02-28", appliesTo: [], source: q("20% launch discount for the first six months.", "Order Form, note 1") }],
        escalators: [{ type: "fixed_pct", pct: 3, firstIncreaseDate: "2026-09-01", appliesTo: [], source: q("3% annual increase on each anniversary.", "6.2") }],
      }),
    ],
    invoices: monthly("s21", "2025-09", "2026-10", () => [line("CLINIC-SUITE", "Clinic software, per clinic", 2, 40000)]),
    expected: {
      findings: [
        ...each("s21", "EXPIRED_DISCOUNT_APPLIED", "2026-03", "2026-08", 20000),
        ...each("s21", "EXPIRED_DISCOUNT_AND_ESCALATOR", "2026-09", "2026-10", 23000),
      ],
      corrections: [{ type: "supplemental_invoice", totalCents: 166000, approverRole: "controller" }],
    },
  },
  {
    id: "s22",
    title: "Underbilled one item, overbilled another",
    purpose: "Both directions on one account: a supplemental invoice and a credit, approved separately.",
    customerName: "Kestrel Security Services",
    // Guard hours Jun-Oct billed 3600 vs 3800: short 200 x 200 hrs = 40000 x 5 = 200000.
    // Patrol vehicle Aug-Oct billed 115000 vs 110000: over 5000 x 3 = 15000.
    terms: [
      terms("s22", "Kestrel Security Services", {
        effectiveDate: "2026-01-01",
        items: [
          { itemCode: "GUARD-HRS", description: "Security officer, per hour", unit: "hour", unitPriceCents: 3800, source: q("Security officers: $38.00 per hour.", "Rate Card") },
          { itemCode: "PATROL-VEH", description: "Mobile patrol, per vehicle", unit: "vehicle", unitPriceCents: 110000, source: q("Mobile patrol: $1,100.00 per vehicle per month.", "Rate Card") },
        ],
      }),
    ],
    invoices: monthly("s22", "2026-01", "2026-10", (m) => [
      line("GUARD-HRS", "Security officer, per hour", 200, m >= "2026-06" ? 3600 : 3800),
      line("PATROL-VEH", "Mobile patrol, per vehicle", 1, m >= "2026-08" ? 115000 : 110000),
    ]),
    expected: {
      findings: [
        ...each("s22", "UNDERBILLED", "2026-06", "2026-10", 40000),
        ...each("s22", "OVERBILLED", "2026-08", "2026-10", 5000),
      ],
      corrections: [
        { type: "supplemental_invoice", totalCents: 200000, approverRole: "controller" },
        { type: "credit_memo", totalCents: 15000, approverRole: "billing_specialist" },
      ],
    },
  },
];

export { q, terms as makeTerms, line, monthly, each };
