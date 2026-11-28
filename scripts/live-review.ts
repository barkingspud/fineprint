/**
 * The whole review on live connected systems, the way the Worker runs it with
 * BILLING_SOURCE=quickbooks and HUBSPOT_ACCESS_TOKEN set:
 *
 *   1. contracts come from HubSpot and Claude drafts their terms (quotes checked)
 *   2. invoices come from QuickBooks and are checked against the terms
 *   3. each exception is investigated with HubSpot notes and QuickBooks credit memos
 *
 * Each step is scored against the hand-checked demo answers.
 *
 *   NODE_USE_ENV_PROXY=1 npm run review:live
 *   npm run review:live -- --only=s02,i01
 *   npm run review:live -- --skip-extraction   # steps 2 and 3 only (no contract reading)
 *
 * Needs the HubSpot test account and QuickBooks sandbox loaded by hubspot:seed and
 * qbo:seed, HUBSPOT_ACCESS_TOKEN, QBO_*, and FINEPRINT_ANTHROPIC_API_KEY. Calls the
 * Claude API (one request per contract, one investigation per exception), so it
 * costs money and runs on demand. Read-only: it writes nothing to either system.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DEMO_SCENARIOS } from "../src/billing/demo";
import { HubSpotSource } from "../src/billing/hubspot";
import { NameMatchedDemoContracts } from "../src/billing/matched";
import { parsePolicy } from "../src/domain/policy";
import type { ContractTerms } from "../src/domain/types";
import { formatCents } from "../src/engine/normalize";
import { pickConfirmedTerms } from "../src/engine/review";
import { DEFAULT_MODEL, extractTerms, type ContractDocument } from "../src/extract/extract";
import { investigate } from "../src/investigate/agent";
import { guardReport } from "../src/investigate/guard";
import type { Investigation } from "../src/investigate/types";
import { evalClient } from "../evals/client";
import { contractCases } from "../evals/contracts";
import { INVESTIGATIONS, type InvestigationCase } from "../evals/investigations";
import { scoreAll } from "../evals/score";
import { compareTerms, quoteStats } from "../evals/score-extraction";
import { INVESTIGATION_GATE, scoreInvestigations } from "../evals/score-investigations";
import { sandboxQbo } from "./qbo-client";

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const skipExtraction = args.includes("--skip-extraction");
const token = process.env.HUBSPOT_ACCESS_TOKEN;
if (!token) throw new Error("Set HUBSPOT_ACCESS_TOKEN.");
const model = process.env.FINEPRINT_MODEL ?? DEFAULT_MODEL;
const client = evalClient();
const policy = parsePolicy(readFileSync("policy/review-policy.yaml", "utf8"));

// The same wiring as the Worker's sources() for quickbooks + HubSpot.
const qbo = sandboxQbo();
const matched = new NameMatchedDemoContracts(qbo);
const hs = new HubSpotSource({ accessToken: token, customerNames: (id) => matched.customerNames(id) });

const scenarios = DEMO_SCENARIOS.filter((s) => !only || only.includes(s.id));
const golden = new Map(contractCases(scenarios).map((c) => [c.scenarioId, c.expected]));
const customers = await qbo.listCustomers();
const catalog = await qbo.listCatalog();

interface Live {
  id: string;
  customerId: string;
  documents: ContractDocument[];
  contractId?: string;
  invoices: Awaited<ReturnType<typeof qbo.listInvoices>>;
  drafted?: ContractTerms;
  fields?: { ok: number; total: number; wrong: string[] };
  quotes?: { total: number; unverified: number };
  unresolved?: number;
  problems: string[];
}

// ---- 1. Contracts from HubSpot, terms drafted by Claude ----
const live: Live[] = [];
let inTok = 0;
let outTok = 0;
async function load(sc: (typeof scenarios)[number]): Promise<Live> {
  const c = customers.find((x) => x.name === sc.customerName);
  if (!c) return { id: sc.id, customerId: "", documents: [], invoices: [], problems: ["customer not found in QuickBooks"] };
  const [contracts, invoices] = await Promise.all([hs.listContracts(c.id), qbo.listInvoices(c.id)]);
  const row: Live = { id: sc.id, customerId: c.id, documents: contracts[0]?.documents ?? [], contractId: contracts[0]?.contractId, invoices, problems: [] };
  const expected = golden.get(sc.id);
  if (!expected) {
    if (contracts.length) row.problems.push(`${contracts.length} HubSpot contract(s) found, expected none`);
    return row;
  }
  if (contracts.length !== 1) row.problems.push(`${contracts.length} HubSpot contracts found, expected 1`);
  if (skipExtraction || !row.contractId) return row;
  const r = await extractTerms({ customerId: c.id, contractId: row.contractId, documents: row.documents, catalog }, { model, client });
  inTok += r.usage.inputTokens;
  outTok += r.usage.outputTokens;
  const cmp = compareTerms(expected, r.terms);
  const q = quoteStats(r.check);
  row.drafted = r.terms;
  row.fields = { ok: cmp.filter((f) => f.ok).length, total: cmp.length, wrong: cmp.filter((f) => !f.ok).map((f) => f.field) };
  row.quotes = { total: q.total, unverified: q.unverified };
  row.unresolved = r.draft.unresolved.length;
  return row;
}
for (let i = 0; i < scenarios.length; i += 5) {
  const batch = await Promise.all(scenarios.slice(i, i + 5).map((sc) => load(sc).catch((e: unknown) => ({ id: sc.id, customerId: "", documents: [], invoices: [], problems: [String(e)] }) as Live)));
  for (const b of batch) console.log(`${b.id}: ${b.invoices.length} invoices${b.fields ? `, terms ${b.fields.ok}/${b.fields.total} fields, ${b.quotes!.unverified} unverified quotes` : ""}${b.problems.length ? ` (${b.problems.join("; ")})` : ""}`);
  live.push(...batch);
}
const byId = new Map(live.map((l) => [l.id, l]));

// ---- 2. QuickBooks invoices checked against the terms ----
// With terms a person confirmed (the golden ones), and with Claude's draft confirmed unedited.
const onLive = (drafted: boolean) =>
  scenarios.map((sc) => {
    const l = byId.get(sc.id)!;
    const terms = drafted && l.drafted ? [{ ...l.drafted, status: "confirmed" as const, version: 99 }] : sc.terms.map((t) => ({ ...t, customerId: l.customerId }));
    // The expected findings name the demo invoice ids; qbo:seed keeps each invoice's document number, so map back by that.
    const demoId = new Map(sc.invoices.map((i) => [i.docNumber, i.id]));
    return { ...sc, invoices: l.invoices.map((i) => ({ ...i, id: demoId.get(i.docNumber) ?? i.id })), terms };
  });
const confirmed = scoreAll(onLive(false), policy).score;
const unreviewed = skipExtraction ? undefined : scoreAll(onLive(true), policy).score;

// ---- 3. Investigations with HubSpot notes and QuickBooks credit memos ----
const invCases: InvestigationCase[] = [];
for (const ic of INVESTIGATIONS.filter((c) => !only || only.includes(c.id))) {
  const l = byId.get(ic.id)!;
  if (!l.customerId) continue;
  const [crm, billingRecords] = await Promise.all([hs.crmRecords(l.customerId), qbo.billingRecords(l.customerId)]);
  invCases.push({ ...ic, invoices: l.invoices, context: { crm, billingRecords, usage: ic.context.usage } });
}
const { score: inv, investigations } = await scoreInvestigations(invCases, policy, async (c, x) => {
  const documents = byId.get(c.id)!.documents;
  const res = await investigate({ exception: x, terms: pickConfirmedTerms(c.terms)!, documents, invoices: c.invoices, context: c.context }, { model, client }).catch(
    (e: unknown): Investigation => {
      const guarded = guardReport(x, undefined, { documents: [], invoices: [], context: c.context });
      return { exception: x, final: guarded.final, overruled: `Call failed: ${String(e)}`, evidenceChecks: [], toolCalls: 0 };
    },
  );
  console.log(`${c.id} ${x.code}: ${res.proposed?.verdict ?? "none"} -> ${res.final.verdict}${res.overruled ? ` (${res.overruled})` : ""}`);
  return res;
});

// ---- Report ----
const extracted = live.filter((l) => l.fields);
const sum = (f: (l: Live) => number) => extracted.reduce((s, l) => s + f(l), 0);
const problems = live.filter((l) => l.problems.length);
const a = inv.withAgent;
const r = inv.rulesOnly;
const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "-");
const failing = (s: typeof confirmed) => s.cases.filter((c) => !c.pass).map((c) => c.id);

const report = `# Live review: HubSpot + QuickBooks

${scenarios.length} demo customers, read live from a HubSpot test account (contracts, notes, side letters) and a QuickBooks sandbox (invoices, credit memos). Model \`${model}\`. Generated by \`npm run review:live\`.

## 1. Contract reading (HubSpot -> Claude)

${
  skipExtraction
    ? "Skipped (--skip-extraction)."
    : `- Contracts read: ${extracted.length}
- Fields matching the hand-checked terms: ${sum((l) => l.fields!.ok)} of ${sum((l) => l.fields!.total)} (${pct(sum((l) => l.fields!.ok), sum((l) => l.fields!.total))})
- Quotes not found in the contract: ${sum((l) => l.quotes!.unverified)} of ${sum((l) => l.quotes!.total)} (target 0)
- Contracts with questions for the reviewer: ${extracted.filter((l) => l.unresolved).length}
- Tokens: ${inTok.toLocaleString()} in, ${outTok.toLocaleString()} out
${extracted.filter((l) => l.fields!.wrong.length).map((l) => `- ${l.id}: differs on ${l.fields!.wrong.join(", ")}`).join("\n")}`
}

## 2. Invoice review (QuickBooks invoices against the terms)

| Terms used | Customers right | Leak found | Leak expected |
|---|---|---|---|
| Confirmed by a person | ${confirmed.cases.filter((c) => c.pass).length} of ${confirmed.cases.length} | ${formatCents(confirmed.cases.reduce((s, c) => s + c.foundLeakCents, 0))} | ${formatCents(confirmed.cases.reduce((s, c) => s + c.expectedLeakCents, 0))} |
${
  unreviewed
    ? `| Claude's draft, unreviewed | ${unreviewed.cases.filter((c) => c.pass).length} of ${unreviewed.cases.length} | ${formatCents(unreviewed.cases.reduce((s, c) => s + c.foundLeakCents, 0))} | ${formatCents(unreviewed.cases.reduce((s, c) => s + c.expectedLeakCents, 0))} |`
    : ""
}

${failing(confirmed).length ? `Wrong with confirmed terms: ${failing(confirmed).join(", ")}.` : "Every customer is right with confirmed terms."}${unreviewed && failing(unreviewed).length ? ` Wrong with the unreviewed draft: ${failing(unreviewed).join(", ")} (this is what the confirmation step catches).` : ""}

## 3. Investigations (HubSpot notes + QuickBooks credit memos)

| | Rules only | Rules plus agent |
|---|---|---|
| Corrections drafted correctly | ${r.corrections.matched} of ${r.corrections.expected} | ${a.corrections.matched} of ${a.corrections.expected} |
| False corrections | ${r.corrections.falseCorrections} (${formatCents(r.falseCorrectionCents)}) | ${a.corrections.falseCorrections} (${formatCents(a.falseCorrectionCents)}) |

- Resolved or escalated correctly: ${a.verdicts.filter((v) => v.correct).length} of ${a.verdicts.length} (gate ${INVESTIGATION_GATE.minVerdictAccuracy * 100}%)
- False dismissals: ${a.falseDismissals} (gate 0)
- Verdicts changed by the deterministic checks: ${a.overruled}

| Case | Exception | Expected | Stands as | Right |
|---|---|---|---|---|
${a.verdicts.map((v) => `| ${v.caseId} | ${v.code} | ${v.expected} | ${v.final} | ${v.correct ? "yes" : "NO"} |`).join("\n")}

Investigation gate: ${inv.gate.pass ? "PASS" : `FAIL (${inv.gate.reasons.join("; ")})`}
${problems.length ? `\n## Connector problems\n\n${problems.map((p) => `- ${p.id}: ${p.problems.join("; ")}`).join("\n")}\n` : ""}`;

mkdirSync("evals/reports", { recursive: true });
writeFileSync("evals/reports/live-review.md", report);
writeFileSync("evals/reports/live-review.json", JSON.stringify({ model, live: live.map(({ invoices, documents, drafted, ...rest }) => ({ ...rest, invoices: invoices.length })), confirmed, unreviewed, investigations: inv, details: Object.fromEntries(investigations) }, null, 2));
console.log(`\n${report}`);
if (problems.length || !inv.gate.pass || failing(confirmed).length) process.exit(1);
