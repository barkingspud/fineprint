import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePolicy } from "../src/domain/policy";
import { pickConfirmedTerms } from "../src/engine/review";
import { exceptionsFrom, investigate } from "../src/investigate/agent";
import { guardReport } from "../src/investigate/guard";
import type { Exception, Investigation, InvestigationReport } from "../src/investigate/types";
import { verifyAuditChain } from "../src/store/audit";
import { investigateRun, listInvestigations } from "../src/store/investigations";
import { confirmTerms, getCorrection, runReview, saveDraftTerms } from "../src/store/workflow";
import { AS_OF } from "../evals/scenarios";
import { makeD1 } from "./d1-shim";
import { contractCases } from "../evals/contracts";
import { INVESTIGATIONS, type InvestigationCase } from "../evals/investigations";
import { reviewCase, scoreInvestigations, type Investigator } from "../evals/score-investigations";

const policy = parsePolicy(readFileSync("policy/review-policy.yaml", "utf8"));
const byId = (id: string) => INVESTIGATIONS.find((c) => c.id === id)!;
const docsFor = (c: InvestigationCase) => contractCases([c])[0]!.documents;
const sources = (c: InvestigationCase) => ({ documents: docsFor(c), invoices: c.invoices, context: c.context });
const exceptionOf = (c: InvestigationCase) => exceptionsFrom(reviewCase(c, policy))[0]!;

type ToolCall = { name: string; input: Record<string, unknown> };

/** An Anthropic client whose model replies are scripted: each turn is a list of tool calls. */
function scriptedClient(turns: ToolCall[][]) {
  const requests: any[] = [];
  let n = 0;
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const calls = turns[n++];
    const content = calls
      ? calls.map((c, i) => ({ type: "tool_use", id: `toolu_${n}_${i}`, name: c.name, input: c.input }))
      : [{ type: "text", text: "Done." }];
    const msg = {
      id: `msg_${n}`,
      type: "message",
      role: "assistant",
      model: body.model,
      content,
      stop_reason: calls ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20 },
    };
    return new Response(JSON.stringify(msg), { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new Anthropic({ apiKey: "test", fetch: fetch as any, maxRetries: 0 });
  return { client, requests };
}

const submit = (r: InvestigationReport): ToolCall => ({ name: "submit_report", input: r as unknown as Record<string, unknown> });

describe("investigation guard", () => {
  it("escalates when no report was submitted", () => {
    const c = byId("i06");
    const g = guardReport(exceptionOf(c), undefined, sources(c));
    expect(g.final.verdict).toBe("escalate");
    expect(g.final.questions.length).toBeGreaterThan(0);
  });

  it("accepts 'explained' backed by a signed side letter, quoted exactly", () => {
    const c = byId("i01");
    const g = guardReport(
      exceptionOf(c),
      {
        verdict: "explained",
        explanation: "A signed side letter extends the discount.",
        evidence: [{ source: "crm", ref: "crm-i01-7", quote: "the 15% introductory discount in Schedule 1 is extended through December 31, 2026" }],
        questions: [],
      },
      sources(c),
    );
    expect(g.overruled).toBeUndefined();
    expect(g.final.verdict).toBe("explained");
  });

  it("won't let an unsigned note explain an exception away", () => {
    const c = byId("i02");
    const g = guardReport(
      exceptionOf(c),
      {
        verdict: "explained",
        explanation: "Sales promised the extension.",
        evidence: [{ source: "crm", ref: "crm-i02-3", quote: "we'd likely extend the intro pricing through year-end" }],
        questions: [],
      },
      sources(c),
    );
    expect(g.final.verdict).toBe("escalate");
    expect(g.overruled).toMatch(/signed document/);
  });

  it("escalates when a quote isn't in the record it cites", () => {
    const c = byId("i04");
    const g = guardReport(
      exceptionOf(c),
      { verdict: "explained", explanation: "Already credited.", evidence: [{ source: "billing", ref: "CM-881", quote: "Full refund issued for 2026." }], questions: [] },
      sources(c),
    );
    expect(g.final.verdict).toBe("escalate");
    expect(g.final.questions.some((q) => q.includes("CM-881"))).toBe(true);
  });

  it("accepts a field quoted from the record as the tools showed it", () => {
    const c = byId("i06");
    const quote = `"unitPriceCents": ${c.invoices[0]!.lines[0]!.unitPriceCents}`;
    const ok = guardReport(
      exceptionOf(c),
      { verdict: "supported", explanation: "Price unchanged.", evidence: [{ source: "invoice", ref: c.invoices[0]!.id, quote }], questions: [] },
      sources(c),
    );
    expect(ok.final.verdict).toBe("supported");
    expect(ok.checks.every((k) => k.found)).toBe(true);
    const wrong = guardReport(
      exceptionOf(c),
      { verdict: "supported", explanation: "Price unchanged.", evidence: [{ source: "invoice", ref: c.invoices[0]!.id, quote: `"unitPriceCents": 999999` }], questions: [] },
      sources(c),
    );
    expect(wrong.final.verdict).toBe("escalate");
  });

  it("won't accept evidence from a record that doesn't exist", () => {
    const c = byId("i05");
    const g = guardReport(
      exceptionOf(c),
      { verdict: "explained", explanation: "Waived.", evidence: [{ source: "contract", ref: "amendment-2", quote: "the 2026 increase is waived" }], questions: [] },
      sources(c),
    );
    expect(g.final.verdict).toBe("escalate");
  });

  it("adds a question to an escalation that has none", () => {
    const c = byId("i05");
    const g = guardReport(exceptionOf(c), { verdict: "escalate", explanation: "Unclear.", evidence: [], questions: [] }, sources(c));
    expect(g.final.questions).toHaveLength(1);
  });
});

describe("investigation agent (scripted model)", () => {
  it("reads the records with its tools, then its report passes through the guard", async () => {
    const c = byId("i04");
    const { client, requests } = scriptedClient([
      [{ name: "list_billing_records", input: {} }, { name: "get_confirmed_terms", input: {} }],
      [submit({ verdict: "explained", explanation: "CM-881 already credited the overcharge.", evidence: [{ source: "billing", ref: "CM-881", quote: "contract allows 3%" }], questions: [] })],
    ]);
    const inv = await investigate(
      { exception: exceptionOf(c), terms: pickConfirmedTerms(c.terms)!, documents: docsFor(c), invoices: c.invoices, context: c.context },
      { client },
    );
    expect(inv.final.verdict).toBe("explained");
    expect(inv.toolCalls).toBe(2);
    // The second request carries the tool results, including the credit memo.
    expect(JSON.stringify(requests[1].messages)).toContain("CM-881");
    expect(requests[0].tools.map((t: { name: string }) => t.name)).toContain("submit_report");
  });

  it("escalates when the model never submits a report", async () => {
    const c = byId("i06");
    const { client } = scriptedClient([[{ name: "list_crm_records", input: {} }]]);
    const inv = await investigate(
      { exception: exceptionOf(c), terms: pickConfirmedTerms(c.terms)!, documents: docsFor(c), invoices: c.invoices, context: c.context },
      { client },
    );
    expect(inv.proposed).toBeUndefined();
    expect(inv.final.verdict).toBe("escalate");
  });

  it("only the tools it was given, and they only read", async () => {
    const c = byId("i06");
    const { client, requests } = scriptedClient([[submit({ verdict: "supported", explanation: "Nothing changes it.", evidence: [], questions: [] })]]);
    await investigate(
      { exception: exceptionOf(c), terms: pickConfirmedTerms(c.terms)!, documents: docsFor(c), invoices: c.invoices, context: c.context },
      { client },
    );
    const names = requests[0].tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["get_confirmed_terms", "get_usage", "list_billing_records", "list_crm_records", "list_invoices", "read_contract_documents", "submit_report"]);
  });
});

describe("investigation scoring", () => {
  it("rules only drafts the five corrections that shouldn't exist", async () => {
    const stands: Investigator = async (_c, x) => {
      const r = { verdict: "supported" as const, explanation: "", evidence: [], questions: [] };
      return { exception: x, proposed: r, final: r, evidenceChecks: [], toolCalls: 0 };
    };
    const { score } = await scoreInvestigations(INVESTIGATIONS, policy, stands);
    expect(score.rulesOnly.corrections.falseCorrections).toBe(5);
    expect(score.withAgent.accuracy).toBeCloseTo(3 / 8);
    expect(score.gate.pass).toBe(false);
  });

  it("an agent that matches the hand-decided verdicts passes the gate with no false corrections", async () => {
    const perfect: Investigator = async (c, x) => {
      const verdict = c.verdicts[x.code] ?? "supported";
      const r = { verdict, explanation: "", evidence: [], questions: verdict === "escalate" ? ["?"] : [] };
      return { exception: x, proposed: r, final: r, evidenceChecks: [], toolCalls: 0 };
    };
    const { score } = await scoreInvestigations(INVESTIGATIONS, policy, perfect);
    expect(score.withAgent.corrections).toEqual({ expected: 3, matched: 3, falseCorrections: 0, missed: 0 });
    expect(score.gate.pass).toBe(true);
  });

  it("explaining away a real leak fails the gate", async () => {
    const dismissive: Investigator = async (c, x) => {
      const verdict = c.id === "i06" ? "explained" : (c.verdicts[x.code] ?? "supported");
      const r = { verdict, explanation: "", evidence: [], questions: [] };
      return { exception: x, proposed: r, final: r, evidenceChecks: [], toolCalls: 0 };
    };
    const { score } = await scoreInvestigations(INVESTIGATIONS, policy, dismissive);
    expect(score.withAgent.falseDismissals).toBe(1);
    expect(score.gate.pass).toBe(false);
  });
});

describe("investigating a stored review", () => {
  const specialist = { email: "sam@example.com", role: "billing_specialist" as const };
  const okCheck = { quotes: [{ path: "items[0]", quote: "x", found: true }], problems: [] };

  async function reviewed(c: InvestigationCase) {
    const db = makeD1();
    const d = await saveDraftTerms(db, c.terms[0]!, { draftedBy: "test", check: okCheck, actor: specialist });
    await confirmTerms(db, d.contractId, d.version, specialist);
    const run = await runReview(db, { customerId: `cus-${c.id}`, invoices: c.invoices, policy, asOf: AS_OF, actor: specialist });
    return { db, run };
  }
  const verdictOf =
    (verdict: InvestigationReport["verdict"]) =>
    async (x: Exception): Promise<Investigation> => {
      const r = { verdict, explanation: "", evidence: [], questions: verdict === "escalate" ? ["Is the extension signed?"] : [] };
      return { exception: x, proposed: r, final: r, evidenceChecks: [], toolCalls: 1 };
    };

  it("an explained exception's correction is withdrawn, not left for approval", async () => {
    const { db, run } = await reviewed(byId("i04"));
    expect(run.correctionIds).toHaveLength(1);
    const out = await investigateRun(db, run.runId, verdictOf("explained"), policy, specialist);
    expect(out.staleCorrectionIds).toEqual(run.correctionIds);
    expect(out.correctionIds).toHaveLength(0);
    expect((await getCorrection(db, run.correctionIds[0]!))!.status).toBe("stale");
    const stored = await listInvestigations(db, run.runId);
    expect(stored.map((i) => i.final.verdict)).toEqual(["explained"]);
    expect(stored[0]!.exception.findings).toHaveLength(6);
    expect((await verifyAuditChain(db)).ok).toBe(true);
  });

  it("supported exceptions leave the drafted corrections as they are", async () => {
    const { db, run } = await reviewed(byId("i06"));
    const out = await investigateRun(db, run.runId, verdictOf("supported"), policy, specialist);
    expect(out.staleCorrectionIds).toHaveLength(0);
    expect((await getCorrection(db, run.correctionIds[0]!))!.status).toBe("pending");
  });

  it("runs once per review, and not after the terms change", async () => {
    const c = byId("i02");
    const { db, run } = await reviewed(c);
    await investigateRun(db, run.runId, verdictOf("escalate"), policy, specialist);
    await expect(investigateRun(db, run.runId, verdictOf("escalate"), policy, specialist)).rejects.toThrow(/already been investigated/);

    const again = await runReview(db, { customerId: `cus-${c.id}`, invoices: c.invoices, policy, asOf: AS_OF, actor: specialist });
    const d2 = await saveDraftTerms(db, c.terms[0]!, { draftedBy: "test", check: okCheck, actor: specialist });
    await confirmTerms(db, d2.contractId, d2.version, specialist);
    let called = false;
    await expect(investigateRun(db, again.runId, async (x) => ((called = true), verdictOf("supported")(x)), policy, specialist)).rejects.toThrow(/changed since this review/);
    expect(called).toBe(false);
  });

  it("viewers can't start an investigation", async () => {
    const { db, run } = await reviewed(byId("i06"));
    await expect(investigateRun(db, run.runId, verdictOf("supported"), policy, { email: "v@example.com", role: "viewer" })).rejects.toThrow(/role/);
  });
});
