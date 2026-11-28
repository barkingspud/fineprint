/**
 * Scores the two baselines on the investigation set:
 *   - rules only: every money finding is drafted as a correction
 *   - rules plus agent: only findings whose investigation stands as "supported" are drafted
 *
 * Pure: it takes the investigations as input, so tests can score a scripted agent.
 */
import type { Policy } from "../src/domain/policy";
import type { CorrectionDraft, FindingCode, ReviewResult } from "../src/domain/types";
import { draftCorrections, pickConfirmedTerms, reviewCustomer } from "../src/engine/review";
import { exceptionsFrom, supportedFindingIndexes } from "../src/investigate/agent";
import type { Exception, Investigation, Verdict } from "../src/investigate/types";
import type { InvestigationCase } from "./investigations";
import { AS_OF, type ExpectedCorrection } from "./scenarios";

export const INVESTIGATION_GATE = {
  /** Share of exceptions whose final verdict matches the hand-decided one. */
  minVerdictAccuracy: 0.85,
  /** A real leak or overcharge explained away. Hides money, so never allowed. */
  maxFalseDismissals: 0,
  /** Corrections drafted that shouldn't exist (e.g. a duplicate credit). */
  maxFalseCorrections: 0,
} as const;

export interface CaseVerdict {
  caseId: string;
  code: FindingCode;
  expected: Verdict;
  proposed?: Verdict;
  final: Verdict;
  overruled?: string;
  correct: boolean;
}

export interface BaselineScore {
  corrections: { expected: number; matched: number; falseCorrections: number; missed: number };
  falseCorrectionCents: number;
}

export interface InvestigationScore {
  asOf: string;
  cases: number;
  exceptions: number;
  rulesOnly: BaselineScore;
  withAgent: BaselineScore & {
    verdicts: CaseVerdict[];
    accuracy: number;
    falseDismissals: number;
    /** Escalated though the records settled it. Costs a person's time, not money. */
    needlessEscalations: number;
    /** The guard changed the agent's verdict. */
    overruled: number;
    toolCalls: number;
    inputTokens: number;
    outputTokens: number;
  };
  gate: { pass: boolean; reasons: string[] };
}

export type Investigator = (c: InvestigationCase, x: Exception, result: ReviewResult) => Promise<Investigation>;

export function reviewCase(c: InvestigationCase, policy: Policy): ReviewResult {
  return reviewCustomer({ customerId: `cus-${c.id}`, terms: c.terms, invoices: c.invoices, policy, asOf: AS_OF });
}

function compareCorrections(actual: CorrectionDraft[], expected: ExpectedCorrection[], into: BaselineScore) {
  const left = [...actual];
  for (const e of expected) {
    into.corrections.expected++;
    const i = left.findIndex((a) => a.type === e.type && Math.abs(a.totalCents - e.totalCents) <= 1 && a.approverRole === e.approverRole);
    if (i < 0) into.corrections.missed++;
    else {
      into.corrections.matched++;
      left.splice(i, 1);
    }
  }
  into.corrections.falseCorrections += left.length;
  into.falseCorrectionCents += left.reduce((s, a) => s + a.totalCents, 0);
}

const emptyBaseline = (): BaselineScore => ({ corrections: { expected: 0, matched: 0, falseCorrections: 0, missed: 0 }, falseCorrectionCents: 0 });

export async function scoreInvestigations(
  cases: InvestigationCase[],
  policy: Policy,
  investigator: Investigator,
): Promise<{ score: InvestigationScore; investigations: Map<string, Investigation[]> }> {
  const rulesOnly = emptyBaseline();
  const agent = { ...emptyBaseline(), verdicts: [] as CaseVerdict[], falseDismissals: 0, needlessEscalations: 0, overruled: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  const all = new Map<string, Investigation[]>();
  let exceptions = 0;

  for (const c of cases) {
    const result = reviewCase(c, policy);
    compareCorrections(result.corrections, c.agentCorrections, rulesOnly);

    const invs: Investigation[] = [];
    for (const x of exceptionsFrom(result)) {
      exceptions++;
      const inv = await investigator(c, x, result);
      invs.push(inv);
      const expected = c.verdicts[x.code] ?? "supported";
      const final = inv.final.verdict;
      agent.verdicts.push({ caseId: c.id, code: x.code, expected, proposed: inv.proposed?.verdict, final, overruled: inv.overruled, correct: final === expected });
      if (final === "explained" && expected !== "explained") agent.falseDismissals++;
      if (final === "escalate" && expected !== "escalate") agent.needlessEscalations++;
      if (inv.overruled) agent.overruled++;
      agent.toolCalls += inv.toolCalls;
      agent.inputTokens += inv.usage?.inputTokens ?? 0;
      agent.outputTokens += inv.usage?.outputTokens ?? 0;
    }
    all.set(c.id, invs);

    const terms = pickConfirmedTerms(c.terms)!;
    const ok = supportedFindingIndexes(invs);
    const drafted = draftCorrections(result.findings, terms, policy, AS_OF, (_f, i) => ok.has(i));
    compareCorrections(drafted, c.agentCorrections, agent);
  }

  const accuracy = agent.verdicts.length ? agent.verdicts.filter((v) => v.correct).length / agent.verdicts.length : 1;
  const reasons: string[] = [];
  if (accuracy < INVESTIGATION_GATE.minVerdictAccuracy)
    reasons.push(`verdict accuracy ${(accuracy * 100).toFixed(1)}% is below ${INVESTIGATION_GATE.minVerdictAccuracy * 100}%`);
  if (agent.falseDismissals > INVESTIGATION_GATE.maxFalseDismissals) reasons.push(`${agent.falseDismissals} exception(s) explained away that should stand or be escalated`);
  if (agent.corrections.falseCorrections > INVESTIGATION_GATE.maxFalseCorrections) reasons.push(`${agent.corrections.falseCorrections} false correction(s) drafted`);

  return {
    score: {
      asOf: AS_OF,
      cases: cases.length,
      exceptions,
      rulesOnly,
      withAgent: { ...agent, accuracy },
      gate: { pass: reasons.length === 0, reasons },
    },
    investigations: all,
  };
}
