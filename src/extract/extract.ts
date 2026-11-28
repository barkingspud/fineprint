import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { ContractTerms, SourceQuote } from "../domain/types";
import { DraftTermsSchema, type DraftTerms } from "./schema";
import { checkDraft, type DraftCheck } from "./verify";

export const DEFAULT_MODEL = "claude-opus-5-5";

export interface ContractDocument {
  id: string;
  title: string;
  /** Plain text of the document. For PDFs, pass `pdfBase64` as well so the model sees the layout. */
  text: string;
  pdfBase64?: string;
}

export interface CatalogItem {
  code: string;
  description: string;
}

export interface ExtractInput {
  customerId: string;
  contractId: string;
  /** Master agreement first, then amendments in date order. */
  documents: ContractDocument[];
  /** The billing system's item list, so the model can propose which code each priced item maps to. */
  catalog: CatalogItem[];
}

export interface ExtractResult {
  draft: DraftTerms;
  check: DraftCheck;
  /** Draft terms, ready for a person to review. Never used to check invoices until confirmed. */
  terms: ContractTerms;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

const SYSTEM = `You read signed customer contracts for a finance team and draft the billing terms they contain.

A person will review your draft side by side with the contract before it is used, and a separate program will check that every quote you give appears in the documents. So:
- For every term, copy the exact words from the contract that state it into "quote". Copy them character for character; don't paraphrase, summarise or fix typos.
- Only record terms the documents actually state. If a field isn't stated, use null or an empty list.
- Where an amendment changes a term, record the amended term and quote the amendment.
- Express each annual increase as its first increase date. "Each anniversary of the Effective Date" means the effective date plus one year.
- Volume tiers here price all units at the tier reached. If the contract prices tiers incrementally instead, put that in "unresolved".
- Anything that affects what the customer should be billed but doesn't fit the fields (CPI-linked increases, caps, credits, rebates, conditions, conflicting clauses) goes in "unresolved" with a question for the reviewer. Never drop a billing term silently.
- For each priced item, propose the matching code from the billing item catalog, or null if none clearly matches.`;

function userContent(input: ExtractInput): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const doc of input.documents) {
    blocks.push(
      doc.pdfBase64
        ? { type: "document", title: doc.title, source: { type: "base64", media_type: "application/pdf", data: doc.pdfBase64 } }
        : { type: "document", title: doc.title, source: { type: "text", media_type: "text/plain", data: doc.text } },
    );
  }
  const catalog = input.catalog.map((c) => `${c.code}: ${c.description}`).join("\n");
  blocks.push({
    type: "text",
    text: `Billing item catalog:\n${catalog}\n\nDraft the billing terms for this customer's contract.`,
  });
  return blocks;
}

/**
 * Ask Claude to draft terms, then check the draft deterministically.
 * The client resolves credentials from the environment (ANTHROPIC_API_KEY); keys are never in code.
 */
export async function extractTerms(
  input: ExtractInput,
  opts: { client?: Anthropic; model?: string; version?: number } = {},
): Promise<ExtractResult> {
  const client = opts.client ?? new Anthropic();
  const model = opts.model ?? DEFAULT_MODEL;

  const response = await client.beta.messages.parse({
    model,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: "medium", format: betaZodOutputFormat(DraftTermsSchema) },
    // If a request is declined by a safety classifier, retry on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content: userContent(input) }],
  });

  if (response.stop_reason === "refusal") {
    throw new Error("The model declined to read this contract. A person needs to enter the terms by hand.");
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error("The contract was too long to draft in one pass. Split it into its documents and try again.");
  }
  const draft = response.parsed_output;
  if (!draft) throw new Error("The model's answer didn't match the terms format.");

  const fullText = input.documents.map((d) => d.text).join("\n\n");
  const check = checkDraft(fullText, draft);
  return {
    draft,
    check,
    terms: toContractTerms(draft, input, opts.version ?? 1),
    model: response.model,
    usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
  };
}

const cents = (dollars: number) => Math.round(dollars * 100);

/** Convert the model's draft into the engine's terms, as a draft awaiting confirmation. */
export function toContractTerms(draft: DraftTerms, input: Pick<ExtractInput, "customerId" | "contractId">, version: number): ContractTerms {
  const source = (q: { quote: string; clause: string | null }): SourceQuote => ({ quote: q.quote, clause: q.clause ?? undefined });
  const items = draft.items.map((i) => ({
    itemCode: i.proposedItemCode ?? `UNMAPPED-${i.description}`,
    description: i.description,
    unit: i.unit,
    unitPriceCents: cents(i.unitPrice),
    tiers: i.tiers.length ? i.tiers.map((t) => ({ fromQty: t.fromQty, unitPriceCents: cents(t.unitPrice) })) : undefined,
    source: source(i),
  }));
  const codesFor = (descriptions: string[]) =>
    descriptions
      .map((d) => items.find((i) => i.description.toLowerCase() === d.toLowerCase())?.itemCode)
      .filter((c): c is string => Boolean(c));

  return {
    contractId: input.contractId,
    version,
    status: "draft",
    customerId: input.customerId,
    customerName: draft.customerName,
    effectiveDate: draft.effectiveDate,
    endDate: draft.endDate ?? undefined,
    autoRenews: draft.autoRenews,
    billingFrequency: draft.billingFrequency,
    items,
    escalators: draft.escalators.map((e) => ({
      type: "fixed_pct",
      pct: e.pct,
      firstIncreaseDate: e.firstIncreaseDate,
      appliesTo: codesFor(e.appliesToDescriptions),
      source: source(e),
    })),
    discounts: draft.discounts.map((d) => ({
      description: d.description,
      pct: d.pct,
      startDate: d.startDate,
      endDate: d.endDate,
      appliesTo: codesFor(d.appliesToDescriptions),
      source: source(d),
    })),
    minimums: draft.minimums.map((m) => ({
      amountCents: cents(m.amount),
      period: m.period,
      appliesTo: codesFor(m.appliesToDescriptions),
      trueUpItemCode: "MIN-TRUEUP",
      source: source(m),
    })),
  };
}
