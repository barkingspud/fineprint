import type { ContractTerms, Discount, Escalator, PricedItem, SourceQuote } from "../domain/types";
import { anniversariesReached, formatCents, normalizeCode, roundCents } from "./normalize";

export interface PriceOptions {
  /** Ignore escalators (to test "was the increase missed?"). */
  skipEscalators?: boolean;
  /** Apply discounts even after they ended (to test "was an expired discount left on?"). */
  includeExpiredDiscounts?: boolean;
  /** Force a specific tier's base price instead of the one the quantity earns. */
  forceTierFromQty?: number;
}

export interface PriceResult {
  unitPriceCents: number;
  workings: string[];
  sources: SourceQuote[];
}

export function findItem(terms: ContractTerms, itemCode: string | undefined, description: string): PricedItem | undefined {
  if (itemCode) {
    const code = normalizeCode(itemCode);
    const byCode = terms.items.find((i) => normalizeCode(i.itemCode) === code);
    if (byCode) return byCode;
  }
  const d = description.trim().toLowerCase();
  return terms.items.find((i) => i.description.trim().toLowerCase() === d);
}

function applies(list: string[], itemCode: string): boolean {
  return list.length === 0 || list.some((c) => normalizeCode(c) === normalizeCode(itemCode));
}

function baseTier(item: PricedItem, qty: number, forceFromQty?: number) {
  if (!item.tiers || item.tiers.length === 0) return { price: item.unitPriceCents, label: "contract price" };
  const sorted = [...item.tiers].sort((a, b) => b.fromQty - a.fromQty);
  const tier =
    forceFromQty !== undefined
      ? sorted.find((t) => t.fromQty === forceFromQty)
      : sorted.find((t) => qty >= t.fromQty) ?? sorted[sorted.length - 1];
  return { price: tier!.unitPriceCents, label: `tier from ${tier!.fromQty} units` };
}

/**
 * The unit price the contract says is owed for `qty` units of `item` on `serviceDate`.
 * Every step is written to `workings` so a reviewer can follow the arithmetic.
 */
export function expectedUnitPrice(
  terms: ContractTerms,
  item: PricedItem,
  qty: number,
  serviceDate: string,
  opts: PriceOptions = {},
): PriceResult {
  const workings: string[] = [];
  const sources: SourceQuote[] = [item.source];

  const base = baseTier(item, qty, opts.forceTierFromQty);
  let price = base.price;
  workings.push(`${item.itemCode} base ${base.label}: ${formatCents(price)}`);

  if (!opts.skipEscalators) {
    for (const esc of terms.escalators.filter((e: Escalator) => applies(e.appliesTo, item.itemCode))) {
      const steps = anniversariesReached(esc.firstIncreaseDate, serviceDate);
      for (let s = 0; s < steps; s++) {
        price = roundCents(price * (1 + esc.pct / 100));
      }
      if (steps > 0) {
        workings.push(`${steps} annual increase(s) of ${esc.pct}% from ${esc.firstIncreaseDate}: ${formatCents(price)}`);
        sources.push(esc.source);
      }
    }
  }

  for (const disc of terms.discounts.filter((d: Discount) => applies(d.appliesTo, item.itemCode))) {
    const active = serviceDate >= disc.startDate && serviceDate <= disc.endDate;
    const expired = serviceDate > disc.endDate;
    if (active || (opts.includeExpiredDiscounts && expired)) {
      price = roundCents(price * (1 - disc.pct / 100));
      workings.push(`${disc.description} (${disc.pct}% off, ${disc.startDate} to ${disc.endDate}): ${formatCents(price)}`);
      sources.push(disc.source);
    } else if (expired) {
      workings.push(`${disc.description} ended ${disc.endDate}, so it no longer applies`);
      sources.push(disc.source);
    }
  }

  return { unitPriceCents: price, workings, sources };
}
