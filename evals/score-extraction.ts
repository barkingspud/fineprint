import type { ContractTerms } from "../src/domain/types";
import { normalizeCode } from "../src/engine/normalize";
import type { DraftCheck } from "../src/extract/verify";

export interface FieldResult {
  field: string;
  expected: unknown;
  actual: unknown;
  ok: boolean;
}

/** Compare drafted terms with the golden terms, field by field. */
export function compareTerms(expected: ContractTerms, actual: ContractTerms): FieldResult[] {
  const out: FieldResult[] = [];
  const cmp = (field: string, e: unknown, a: unknown) => out.push({ field, expected: e, actual: a, ok: JSON.stringify(e) === JSON.stringify(a) });

  cmp("effectiveDate", expected.effectiveDate, actual.effectiveDate);
  cmp("endDate", expected.endDate ?? null, actual.endDate ?? null);
  cmp("autoRenews", expected.autoRenews, actual.autoRenews);
  cmp("billingFrequency", expected.billingFrequency, actual.billingFrequency);
  cmp("items.count", expected.items.length, actual.items.length);

  for (const ei of expected.items) {
    const ai = actual.items.find((x) => normalizeCode(x.itemCode) === normalizeCode(ei.itemCode));
    cmp(`items[${ei.itemCode}].mapped`, true, Boolean(ai));
    if (!ai) continue;
    cmp(`items[${ei.itemCode}].unitPrice`, ei.unitPriceCents, ai.unitPriceCents);
    cmp(
      `items[${ei.itemCode}].tiers`,
      (ei.tiers ?? []).map((t) => [t.fromQty, t.unitPriceCents]),
      (ai.tiers ?? []).map((t) => [t.fromQty, t.unitPriceCents]).sort((a, b) => a[0]! - b[0]!),
    );
  }
  cmp("escalators", expected.escalators.map((e) => [e.pct, e.firstIncreaseDate]), actual.escalators.map((e) => [e.pct, e.firstIncreaseDate]));
  cmp("discounts", expected.discounts.map((d) => [d.pct, d.startDate, d.endDate]), actual.discounts.map((d) => [d.pct, d.startDate, d.endDate]));
  cmp("minimums", expected.minimums.map((m) => [m.amountCents, m.period]), actual.minimums.map((m) => [m.amountCents, m.period]));
  return out;
}

export function quoteStats(check: DraftCheck) {
  const total = check.quotes.length;
  const verified = check.quotes.filter((q) => q.found).length;
  return { total, verified, unverified: total - verified };
}
