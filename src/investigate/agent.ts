/**
 * The investigation agent: one bounded job.
 *
 * When the rules flag an exception, the agent reads the customer's records
 * (contract documents, invoices, CRM notes and side letters, credits and
 * adjustments already in billing, usage) to work out WHY the invoice differs
 * from the contract. It then backs the finding with evidence, explains it away
 * with evidence, or escalates with specific questions.
 *
 * It can only read, only about this one customer, for a limited number of
 * steps. It never computes or changes an amount, and its verdict is checked
 * by guard.ts before anything acts on it.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { ContractTerms, Finding, IssuedInvoice, ReviewResult } from "../domain/types";
import { formatCents } from "../engine/normalize";
import { DEFAULT_MODEL, type ContractDocument } from "../extract/extract";
import { guardReport } from "./guard";
import type { CustomerContext, Exception, Investigation, InvestigationReport } from "./types";

export const MAX_TOOL_ROUNDS = 8;

export interface InvestigationInput {
  exception: Exception;
  terms: ContractTerms;
  documents: ContractDocument[];
  invoices: IssuedInvoice[];
  context: CustomerContext;
}

/** Group money findings by cause, so one investigation covers e.g. all months of a missed increase. */
export function exceptionsFrom(result: ReviewResult): Exception[] {
  const groups = new Map<string, Exception>();
  result.findings.forEach((f, i) => {
    if (f.kind === "review" || f.amountCents === 0) return;
    const key = `${f.code}|${f.itemCode ?? ""}`;
    const g = groups.get(key) ?? { customerId: result.customerId, code: f.code, findingIndexes: [], findings: [], totalCents: 0 };
    g.findingIndexes.push(i);
    g.findings.push(f);
    g.totalCents += f.amountCents;
    groups.set(key, g);
  });
  return [...groups.values()];
}

const SYSTEM = `You investigate billing exceptions for a finance team.

A rules engine compared a customer's invoices with their confirmed contract terms and flagged an exception. The rules and their arithmetic are correct for the terms they were given; your job is to find out whether something outside those terms changes the picture, using only the records your tools return.

Look for, in particular:
- a signed amendment or side letter that changed a price, discount, increase or minimum
- a credit memo, adjustment or separate invoice already in billing that settled the difference
- usage records that show the billed quantity or tier is right or wrong
- notes that suggest a promise was made but not signed

Then call submit_report exactly once:
- "supported": the exception stands and nothing in the records explains it. Cite what you checked.
- "explained": a SIGNED document or a record ALREADY IN BILLING accounts for the difference, so it should not be billed or credited again. Quote it.
- "escalate": the records conflict or a key fact can't be confirmed (for example, a note mentions an extension or amendment that isn't signed or can't be found). Ask the specific questions a person must answer.

Rules for evidence: quote the exact words from the record you cite, character for character, with its id. Notes and emails can raise questions but can't explain an exception away on their own. Don't calculate or restate amounts; the amounts are fixed. Be brief.`;

function describe(x: Exception): string {
  const lines = x.findings.map((f) => `- ${f.message}${f.invoiceId ? ` [invoice ${f.invoiceId}]` : ""}${f.period ? ` [period ${f.period}]` : ""}`);
  return `Exception ${x.code} for customer ${x.customerId}, ${x.findings.length} finding(s), ${formatCents(x.totalCents)} in total:\n${lines.join("\n")}`;
}

/**
 * Run one investigation. Pass a client to control credentials and transport; in
 * tests, pass a fake that scripts the model's tool calls.
 */
export async function investigate(
  input: InvestigationInput,
  opts: { client?: Anthropic; model?: string } = {},
): Promise<Investigation> {
  const client = opts.client ?? new Anthropic();
  const model = opts.model ?? DEFAULT_MODEL;
  const { context, invoices, documents, terms } = input;
  let report: InvestigationReport | undefined;
  let toolCalls = 0;
  const count = <T>(v: T) => {
    toolCalls++;
    return JSON.stringify(v, null, 1);
  };

  const tools = [
    betaZodTool({
      name: "read_contract_documents",
      description: "The signed contract documents on file (master agreement and amendments), with ids.",
      inputSchema: z.object({}),
      run: async () => count(documents.map((d) => ({ id: d.id, title: d.title, text: d.text }))),
    }),
    betaZodTool({
      name: "get_confirmed_terms",
      description: "The contract terms a person confirmed and the rules used, with the quote each came from.",
      inputSchema: z.object({}),
      run: async () => count(terms),
    }),
    betaZodTool({
      name: "list_invoices",
      description: "Invoices issued to this customer, optionally between two dates (yyyy-mm-dd).",
      inputSchema: z.object({ from: z.string().optional(), to: z.string().optional() }),
      run: async ({ from, to }) =>
        count(invoices.filter((i) => (!from || i.invoiceDate >= from) && (!to || i.invoiceDate <= to))),
    }),
    betaZodTool({
      name: "list_billing_records",
      description: "Credit memos, adjustments and standalone invoices already recorded in billing for this customer.",
      inputSchema: z.object({}),
      run: async () => count(context.billingRecords),
    }),
    betaZodTool({
      name: "list_crm_records",
      description: "CRM notes, email summaries and side letters for this customer. `signed` is true only for documents both parties signed.",
      inputSchema: z.object({}),
      run: async () => count(context.crm),
    }),
    betaZodTool({
      name: "get_usage",
      description: "Metered usage records for this customer, for checking quantities and volume tiers.",
      inputSchema: z.object({ itemCode: z.string().optional() }),
      run: async ({ itemCode }) => count(context.usage.filter((u) => !itemCode || u.itemCode === itemCode)),
    }),
    betaZodTool({
      name: "submit_report",
      description: "Submit your conclusion. Call exactly once, last.",
      inputSchema: z.object({
        verdict: z.enum(["supported", "explained", "escalate"]),
        explanation: z.string().describe("Two or three sentences a controller can read."),
        evidence: z
          .array(
            z.object({
              source: z.enum(["contract", "crm", "billing", "invoice", "usage"]),
              ref: z.string().describe("The record id: document id, CRM id, billing record id, invoice id, or usage period."),
              quote: z.string().describe("Exact words from that record."),
            }),
          )
          .describe("What you relied on."),
        questions: z.array(z.string()).describe("For escalate: the specific questions a person must answer. Otherwise empty."),
      }),
      run: async (r) => {
        if (!report) report = r;
        return "Report recorded. You're done.";
      },
    }),
  ];

  const final = await client.beta.messages.toolRunner({
    model,
    max_tokens: 16000,
    max_iterations: MAX_TOOL_ROUNDS,
    system: SYSTEM,
    output_config: { effort: "medium" },
    // If a request is declined by a safety classifier, retry on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    tools,
    messages: [{ role: "user", content: describe(input.exception) }],
  });

  const guarded = guardReport(input.exception, report, { documents, invoices, context });
  return {
    exception: input.exception,
    proposed: report,
    final: guarded.final,
    overruled: guarded.overruled,
    evidenceChecks: guarded.checks,
    toolCalls,
    model: final.model,
    usage: { inputTokens: final.usage.input_tokens, outputTokens: final.usage.output_tokens },
  };
}

/** Which findings may be drafted as corrections after investigation: only supported ones. */
export function supportedFindingIndexes(investigations: Investigation[]): Set<number> {
  const ok = new Set<number>();
  for (const inv of investigations) {
    if (inv.final.verdict === "supported") inv.exception.findingIndexes.forEach((i) => ok.add(i));
  }
  return ok;
}

export type { Finding };
