import type { Policy } from "../domain/policy";
import type {
  ApproverRole,
  ContractTerms,
  CorrectionDraft,
  CorrectionLine,
  Finding,
  FindingCode,
  IssuedInvoice,
  PricedItem,
  ReviewResult,
} from "../domain/types";
import { addDays, addMonths, formatCents, monthKey, normalizeCode, periodBounds, quarterKey, roundCents } from "./normalize";
import { expectedUnitPrice, findItem } from "./pricing";

export interface ReviewInput {
  customerId: string;
  /** All versions of this customer's terms. Only a confirmed version is ever used. */
  terms: ContractTerms[];
  invoices: IssuedInvoice[];
  policy: Policy;
  /** The review date. Periods that haven't closed by then aren't checked. */
  asOf: string;
}

/**
 * Check every invoice for one customer against their confirmed contract terms.
 *
 * Deterministic: the same terms, invoices, policy and date always give the
 * same findings. The model never decides what is owed. It only drafts terms,
 * which a person confirms before this function will use them.
 */
export function reviewCustomer(input: ReviewInput): ReviewResult {
  const { policy, asOf, customerId } = input;
  const terms = pickConfirmedTerms(input.terms);
  const invoices = [...input.invoices].sort((a, b) => serviceDate(a).localeCompare(serviceDate(b)));
  const findings: Finding[] = [];

  if (!terms) {
    findings.push({
      code: "NO_CONFIRMED_TERMS",
      kind: "review",
      amountCents: 0,
      message:
        "No confirmed contract terms for this customer, so nothing was checked. " +
        "Draft terms must be confirmed by a person first.",
      sources: [],
    });
    return result(input, undefined, findings, []);
  }

  for (const inv of invoices) reviewInvoice(inv, terms, policy, findings);
  reviewCoverageAndMinimums(invoices, terms, policy, asOf, findings);

  noteBackbillWindow(findings, policy, asOf);
  const corrections = draftCorrections(findings, terms, policy, asOf);
  return result(input, terms, findings, corrections);

  function result(i: ReviewInput, t: ContractTerms | undefined, f: Finding[], c: CorrectionDraft[]): ReviewResult {
    return {
      customerId,
      contractId: t?.contractId,
      termsVersion: t?.version,
      policyVersion: policy.version,
      reviewedInvoiceIds: t ? i.invoices.map((x) => x.id) : [],
      findings: f,
      corrections: c,
      leakCents: f.filter((x) => x.kind === "leak").reduce((s, x) => s + x.amountCents, 0),
      overbillCents: f.filter((x) => x.kind === "overbill").reduce((s, x) => s + x.amountCents, 0),
    };
  }
}

export function pickConfirmedTerms(all: ContractTerms[]): ContractTerms | undefined {
  return all.filter((t) => t.status === "confirmed").sort((a, b) => b.version - a.version)[0];
}

function serviceDate(inv: IssuedInvoice): string {
  return inv.periodStart ?? inv.invoiceDate;
}

function trueUpCodes(terms: ContractTerms): Set<string> {
  return new Set(terms.minimums.map((m) => normalizeCode(m.trueUpItemCode)));
}

/** Net amount of each line after spreading any invoice-level discount across lines by value. */
function netLineAmounts(inv: IssuedInvoice): number[] {
  const gross = inv.lines.reduce((s, l) => s + Math.max(l.amountCents, 0), 0);
  return inv.lines.map((l) =>
    gross > 0 && l.amountCents > 0 ? l.amountCents - roundCents((inv.discountCents * l.amountCents) / gross) : l.amountCents,
  );
}

function reviewInvoice(inv: IssuedInvoice, terms: ContractTerms, policy: Policy, findings: Finding[]) {
  const date = serviceDate(inv);
  if (terms.endDate && !terms.autoRenews && date > terms.endDate) {
    findings.push({
      code: "BILLED_AFTER_CONTRACT_END",
      kind: "review",
      amountCents: 0,
      invoiceId: inv.id,
      message: `Invoice ${inv.docNumber} covers ${date}, after the contract ended on ${terms.endDate} with no auto-renewal. Check whether a renewal was signed.`,
      sources: [],
    });
    return;
  }

  const net = netLineAmounts(inv);
  const trueUps = trueUpCodes(terms);

  inv.lines.forEach((line, idx) => {
    if (line.itemCode && trueUps.has(normalizeCode(line.itemCode))) return; // counted in the minimum check
    const item = findItem(terms, line.itemCode, line.description);
    if (!item) {
      findings.push({
        code: "ITEM_NOT_IN_CONTRACT",
        kind: "review",
        amountCents: 0,
        invoiceId: inv.id,
        invoiceLine: idx,
        itemCode: line.itemCode,
        message: `Invoice ${inv.docNumber} line ${idx + 1} ("${line.description}") isn't priced in the contract. It may be an add-on sold separately.`,
        sources: [],
      });
      return;
    }
    if (line.qty <= 0) return;

    const expected = expectedUnitPrice(terms, item, line.qty, date);
    const expectedAmount = expected.unitPriceCents * line.qty;
    const billedAmount = net[idx]!;
    const tolerance = policy.pricing.unit_price_tolerance_cents * line.qty;
    const diff = expectedAmount - billedAmount;
    if (Math.abs(diff) <= tolerance) return;

    const billedUnit = billedAmount / line.qty;
    const workings = [
      ...expected.workings,
      `Expected ${line.qty} x ${formatCents(expected.unitPriceCents)} = ${formatCents(expectedAmount)}`,
      `Billed ${formatCents(billedAmount)}${inv.discountCents ? " after the invoice discount" : ""}`,
    ];

    if (diff < 0) {
      findings.push({
        code: "OVERBILLED",
        kind: "overbill",
        amountCents: -diff,
        invoiceId: inv.id,
        invoiceLine: idx,
        itemCode: item.itemCode,
        period: date,
        message: `Invoice ${inv.docNumber} charged ${formatCents(-diff)} more for ${item.description} than the contract allows.`,
        sources: expected.sources,
        workings,
      });
      return;
    }

    const code = diagnoseUnderbill(terms, item, line.qty, date, billedUnit, policy);
    findings.push({
      code,
      kind: "leak",
      amountCents: diff,
      invoiceId: inv.id,
      invoiceLine: idx,
      itemCode: item.itemCode,
      period: date,
      message: underbillMessage(code, inv.docNumber, item, diff),
      sources: expected.sources,
      workings,
    });
  });
}

/** Work out the most likely reason a line was underbilled, by testing what the billed price matches. */
function diagnoseUnderbill(
  terms: ContractTerms,
  item: PricedItem,
  qty: number,
  date: string,
  billedUnit: number,
  policy: Policy,
): FindingCode {
  const tol = policy.pricing.unit_price_tolerance_cents;
  const near = (cents: number) => Math.abs(cents - billedUnit) <= tol;

  if (near(expectedUnitPrice(terms, item, qty, date, { includeExpiredDiscounts: true }).unitPriceCents)) {
    return "EXPIRED_DISCOUNT_APPLIED";
  }
  if (near(expectedUnitPrice(terms, item, qty, date, { skipEscalators: true }).unitPriceCents)) {
    return "ESCALATOR_NOT_APPLIED";
  }
  if (
    near(expectedUnitPrice(terms, item, qty, date, { skipEscalators: true, includeExpiredDiscounts: true }).unitPriceCents)
  ) {
    // Both missed: the old discounted price simply carried on.
    return "EXPIRED_DISCOUNT_AND_ESCALATOR";
  }
  for (const tier of item.tiers ?? []) {
    if (near(expectedUnitPrice(terms, item, qty, date, { forceTierFromQty: tier.fromQty }).unitPriceCents)) {
      return "WRONG_TIER";
    }
  }
  return "UNDERBILLED";
}

function underbillMessage(code: FindingCode, doc: string, item: PricedItem, diff: number): string {
  const amt = formatCents(diff);
  switch (code) {
    case "ESCALATOR_NOT_APPLIED":
      return `Invoice ${doc} billed ${item.description} at the old price. The contracted annual increase wasn't applied (${amt} short).`;
    case "EXPIRED_DISCOUNT_APPLIED":
      return `Invoice ${doc} still applied a discount on ${item.description} after it ended (${amt} short).`;
    case "EXPIRED_DISCOUNT_AND_ESCALATOR":
      return `Invoice ${doc} billed ${item.description} at the old introductory price. The discount had ended and the annual increase wasn't applied (${amt} short).`;
    case "WRONG_TIER":
      return `Invoice ${doc} priced ${item.description} at the wrong volume tier for the quantity billed (${amt} short).`;
    default:
      return `Invoice ${doc} billed ${item.description} below the contract price (${amt} short).`;
  }
}

function periodKey(iso: string, period: "month" | "quarter") {
  return period === "month" ? monthKey(iso) : quarterKey(iso);
}

function reviewCoverageAndMinimums(
  invoices: IssuedInvoice[],
  terms: ContractTerms,
  policy: Policy,
  asOf: string,
  findings: Finding[],
) {
  const freq = terms.billingFrequency === "monthly" ? "month" : "quarter";
  const covered = new Set(invoices.map((i) => periodKey(serviceDate(i), freq)));
  const missing = new Set<string>();

  // Every closed billing period from the start of the contract should have an invoice.
  let cursor = periodBounds(terms.effectiveDate, freq).start;
  const step = freq === "month" ? 1 : 3;
  while (true) {
    const { start, end } = periodBounds(cursor, freq);
    if (addDays(end, policy.coverage.missing_invoice_grace_days) > asOf) break;
    if (terms.endDate && !terms.autoRenews && start > terms.endDate) break;
    const key = periodKey(start, freq);
    if (!covered.has(key)) {
      missing.add(key);
      const min = terms.minimums.find((m) => m.period === freq);
      findings.push({
        code: "MISSING_INVOICE",
        kind: min ? "leak" : "review",
        amountCents: min ? min.amountCents : 0,
        period: start,
        message: min
          ? `No invoice was issued for ${key}. At least the ${formatCents(min.amountCents)} minimum is owed.`
          : `No invoice was issued for ${key}. Check whether service was delivered.`,
        sources: min ? [min.source] : [],
      });
    }
    cursor = addMonths(start, step);
  }

  // Minimum commitments: billed covered items plus any true-up must reach the minimum.
  for (const min of terms.minimums) {
    const byPeriod = new Map<string, { billed: number; start: string; trueUp: number }>();
    for (const inv of invoices) {
      const date = serviceDate(inv);
      if (terms.endDate && !terms.autoRenews && date > terms.endDate) continue;
      const key = periodKey(date, min.period);
      const entry = byPeriod.get(key) ?? { billed: 0, start: periodBounds(date, min.period).start, trueUp: 0 };
      const net = netLineAmounts(inv);
      inv.lines.forEach((l, idx) => {
        const code = l.itemCode ? normalizeCode(l.itemCode) : "";
        if (code === normalizeCode(min.trueUpItemCode)) entry.trueUp += net[idx]!;
        else if (min.appliesTo.length === 0 || min.appliesTo.some((c) => normalizeCode(c) === code)) entry.billed += net[idx]!;
      });
      byPeriod.set(key, entry);
    }
    for (const [key, { billed, trueUp, start }] of byPeriod) {
      if (missing.has(key)) continue;
      const { end } = periodBounds(start, min.period);
      if (end > asOf) continue; // period still open
      const shortfall = min.amountCents - billed - trueUp;
      if (shortfall > policy.pricing.unit_price_tolerance_cents) {
        findings.push({
          code: "MINIMUM_SHORTFALL_NOT_BILLED",
          kind: "leak",
          amountCents: shortfall,
          period: start,
          message: `${key} billed ${formatCents(billed + trueUp)} against a ${formatCents(min.amountCents)} minimum. The ${formatCents(shortfall)} shortfall wasn't invoiced.`,
          sources: [min.source],
          workings: [
            `Covered items billed: ${formatCents(billed)}`,
            `True-up billed: ${formatCents(trueUp)}`,
            `Minimum: ${formatCents(min.amountCents)}`,
          ],
        });
      }
    }
  }
}

export function routeApprover(totalCents: number, policy: Policy): ApproverRole {
  return policy.approval_bands.find((b) => b.max_cents === undefined || totalCents <= b.max_cents)!.role;
}

function noteBackbillWindow(findings: Finding[], policy: Policy, asOf: string) {
  const cutoff = addMonths(asOf, -policy.corrections.backbill_lookback_months);
  for (const f of findings) {
    if (f.kind === "leak" && f.amountCents > 0 && f.period && f.period < cutoff) {
      f.message += ` This is outside the ${policy.corrections.backbill_lookback_months}-month back-billing window, so it isn't included in the draft.`;
    }
  }
}

/**
 * Draft corrections from findings. `include` lets a caller leave findings out
 * (for example ones an investigation explained or escalated); amounts always
 * come from the findings themselves.
 */
export function draftCorrections(
  findings: Finding[],
  terms: ContractTerms,
  policy: Policy,
  asOf: string,
  include: (f: Finding, index: number) => boolean = () => true,
): CorrectionDraft[] {
  const cutoff = addMonths(asOf, -policy.corrections.backbill_lookback_months);
  const drafts: CorrectionDraft[] = [];

  const leakLines: CorrectionLine[] = [];
  const creditLines: CorrectionLine[] = [];
  findings.forEach((f, i) => {
    if (!include(f, i)) return;
    if (f.kind === "leak" && f.amountCents > 0) {
      if (f.period && f.period < cutoff) return;
      leakLines.push({ itemCode: f.itemCode ?? "ADJUSTMENT", description: f.message, amountCents: f.amountCents, findingIndex: i });
    } else if (f.kind === "overbill" && f.amountCents > 0) {
      // Money owed back is always credited, however old.
      creditLines.push({ itemCode: f.itemCode ?? "ADJUSTMENT", description: f.message, amountCents: f.amountCents, findingIndex: i });
    }
  });

  const make = (type: CorrectionDraft["type"], lines: CorrectionLine[]): CorrectionDraft => {
    const total = lines.reduce((s, l) => s + l.amountCents, 0);
    return {
      type,
      customerId: terms.customerId,
      contractId: terms.contractId,
      termsVersion: terms.version,
      lines,
      totalCents: total,
      approverRole: routeApprover(total, policy),
      policyVersion: policy.version,
    };
  };

  const leakTotal = leakLines.reduce((s, l) => s + l.amountCents, 0);
  if (leakLines.length > 0 && leakTotal >= policy.corrections.min_supplemental_cents) {
    drafts.push(make("supplemental_invoice", leakLines));
  }
  const creditTotal = creditLines.reduce((s, l) => s + l.amountCents, 0);
  if (creditLines.length > 0 && creditTotal >= policy.corrections.min_credit_cents) {
    drafts.push(make("credit_memo", creditLines));
  }
  return drafts;
}
