import type { DraftTerms } from "./schema";

export interface QuoteCheck {
  /** Which term, e.g. "items[0]" or "escalators[1]". */
  path: string;
  quote: string;
  found: boolean;
}

export interface DraftCheck {
  quotes: QuoteCheck[];
  problems: string[];
}

/** Collapse whitespace, unify quotes and dashes so line wrapping and typography don't break a match. */
export function canonical(text: string): string {
  return text
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Deterministic checks on what the model drafted, before a person sees it.
 *
 * The important one: every quote must appear in the document. A term whose
 * quote isn't in the contract is treated as invented and shown as such.
 */
export function checkDraft(documentText: string, draft: DraftTerms): DraftCheck {
  const doc = canonical(documentText);
  const quotes: QuoteCheck[] = [];
  const problems: string[] = [];

  const add = (path: string, quote: string) => {
    const found = quote.trim().length > 0 && doc.includes(canonical(quote));
    quotes.push({ path, quote, found });
    if (!found) problems.push(`${path}: the quoted text isn't in the contract`);
  };

  draft.items.forEach((t, i) => add(`items[${i}]`, t.quote));
  draft.escalators.forEach((t, i) => add(`escalators[${i}]`, t.quote));
  draft.discounts.forEach((t, i) => add(`discounts[${i}]`, t.quote));
  draft.minimums.forEach((t, i) => add(`minimums[${i}]`, t.quote));
  draft.unresolved.forEach((t, i) => add(`unresolved[${i}]`, t.quote));

  const dates: [string, string | null][] = [
    ["effectiveDate", draft.effectiveDate],
    ["endDate", draft.endDate],
    ...draft.escalators.map((e, i): [string, string] => [`escalators[${i}].firstIncreaseDate`, e.firstIncreaseDate]),
    ...draft.discounts.flatMap((d, i): [string, string][] => [
      [`discounts[${i}].startDate`, d.startDate],
      [`discounts[${i}].endDate`, d.endDate],
    ]),
  ];
  for (const [path, value] of dates) {
    if (value !== null && !ISO.test(value)) problems.push(`${path}: "${value}" isn't a yyyy-mm-dd date`);
  }

  draft.items.forEach((t, i) => {
    if (!(t.unitPrice >= 0)) problems.push(`items[${i}]: price must be zero or more`);
    if (!t.proposedItemCode) problems.push(`items[${i}]: no billing item matched; a person must pick one`);
  });
  draft.discounts.forEach((d, i) => {
    if (d.endDate < d.startDate) problems.push(`discounts[${i}]: ends before it starts`);
  });
  if (draft.unresolved.length > 0) {
    problems.push(`${draft.unresolved.length} term(s) need a person's decision before confirming`);
  }
  return { quotes, problems };
}

/** The same quote check for terms that didn't come from the model (typed in, or edited by a person). */
export function checkTermsQuotes(documentText: string, terms: import("../domain/types").ContractTerms): DraftCheck {
  const doc = canonical(documentText);
  const quotes: QuoteCheck[] = [];
  const add = (path: string, quote: string) => quotes.push({ path, quote, found: quote.trim().length > 0 && doc.includes(canonical(quote)) });
  terms.items.forEach((t, i) => add(`items[${i}]`, t.source.quote));
  terms.escalators.forEach((t, i) => add(`escalators[${i}]`, t.source.quote));
  terms.discounts.forEach((t, i) => add(`discounts[${i}]`, t.source.quote));
  terms.minimums.forEach((t, i) => add(`minimums[${i}]`, t.source.quote));
  return { quotes, problems: quotes.filter((q) => !q.found).map((q) => `${q.path}: the quoted text isn't in the contract`) };
}
