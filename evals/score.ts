import type { Policy } from "../src/domain/policy";
import type { Finding, ReviewResult } from "../src/domain/types";
import { reviewCustomer } from "../src/engine/review";
import { AS_OF, type ExpectedFinding, type Scenario } from "./scenarios";

/** Release gate. Changing these numbers is a policy decision, reviewed like code. */
export const GATE = {
  /** Corrections drafted that shouldn't exist or have the wrong amount. A wrong invoice to a customer does real damage. */
  maxFalseCorrections: 0,
  /** Money we owe a customer that we failed to find. We never hide our own overcharges. */
  maxMissedOverbills: 0,
  /** Share of recoverable leaks found with the right amount. */
  minLeakRecall: 0.95,
} as const;

export interface CaseResult {
  id: string;
  title: string;
  pass: boolean;
  problems: string[];
  expectedLeakCents: number;
  foundLeakCents: number;
}

export interface Score {
  policyVersion: string;
  asOf: string;
  cases: CaseResult[];
  monetary: { expected: number; found: number; falsePositives: number; diagnosedCorrectly: number };
  leaks: { expected: number; found: number; recall: number };
  overbills: { expected: number; found: number; missed: number };
  review: { expected: number; found: number; falsePositives: number };
  corrections: { expected: number; matched: number; falseCorrections: number; missedCorrections: number };
  dollars: { expectedLeakCents: number; foundLeakCents: number; expectedOverbillCents: number; foundOverbillCents: number };
  gate: { pass: boolean; reasons: string[] };
}

const keyOf = (f: Finding): string => f.invoiceId ?? f.period ?? "-";

export function scoreAll(scenarios: Scenario[], policy: Policy): { score: Score; results: Map<string, ReviewResult> } {
  const results = new Map<string, ReviewResult>();
  const cases: CaseResult[] = [];
  const s: Score = {
    policyVersion: policy.version,
    asOf: AS_OF,
    cases,
    monetary: { expected: 0, found: 0, falsePositives: 0, diagnosedCorrectly: 0 },
    leaks: { expected: 0, found: 0, recall: 1 },
    overbills: { expected: 0, found: 0, missed: 0 },
    review: { expected: 0, found: 0, falsePositives: 0 },
    corrections: { expected: 0, matched: 0, falseCorrections: 0, missedCorrections: 0 },
    dollars: { expectedLeakCents: 0, foundLeakCents: 0, expectedOverbillCents: 0, foundOverbillCents: 0 },
    gate: { pass: true, reasons: [] },
  };

  for (const sc of scenarios) {
    const r = reviewCustomer({
      customerId: `cus-${sc.id}`,
      terms: sc.terms,
      invoices: sc.invoices,
      policy,
      asOf: AS_OF,
    });
    results.set(sc.id, r);
    const problems: string[] = [];

    // Split expected into money findings (amount > 0) and review flags.
    const expMoney = sc.expected.findings.filter((f) => f.amountCents > 0);
    const expReview = sc.expected.findings.filter((f) => f.amountCents === 0);
    const actMoney = r.findings.filter((f) => f.kind !== "review");
    const actReview = r.findings.filter((f) => f.kind === "review");

    const used = new Set<Finding>();
    let caseExpectedLeak = 0;
    let caseFoundLeak = 0;
    for (const e of expMoney) {
      const isOver = e.code === "OVERBILLED";
      s.monetary.expected++;
      if (isOver) {
        s.overbills.expected++;
        s.dollars.expectedOverbillCents += e.amountCents;
      } else {
        s.leaks.expected++;
        s.dollars.expectedLeakCents += e.amountCents;
        caseExpectedLeak += e.amountCents;
      }
      const hit = actMoney.find(
        (a) => !used.has(a) && keyOf(a) === e.at && (a.kind === "overbill") === isOver && Math.abs(a.amountCents - e.amountCents) <= 1,
      );
      if (!hit) {
        problems.push(`missed ${e.code} at ${e.at} (${e.amountCents}c)${describeNear(actMoney, e)}`);
        if (isOver) s.overbills.missed++;
        continue;
      }
      used.add(hit);
      s.monetary.found++;
      if (hit.code === e.code) s.monetary.diagnosedCorrectly++;
      else problems.push(`right amount at ${e.at} but diagnosed ${hit.code}, expected ${e.code}`);
      if (isOver) {
        s.overbills.found++;
        s.dollars.foundOverbillCents += hit.amountCents;
      } else {
        s.leaks.found++;
        s.dollars.foundLeakCents += hit.amountCents;
        caseFoundLeak += hit.amountCents;
      }
    }
    for (const a of actMoney) {
      if (!used.has(a)) {
        s.monetary.falsePositives++;
        problems.push(`unexpected ${a.code} at ${keyOf(a)} (${a.amountCents}c)`);
      }
    }

    const usedReview = new Set<Finding>();
    for (const e of expReview) {
      s.review.expected++;
      const hit = actReview.find((a) => !usedReview.has(a) && a.code === e.code && keyOf(a) === e.at);
      if (hit) {
        usedReview.add(hit);
        s.review.found++;
      } else problems.push(`missed review flag ${e.code} at ${e.at}`);
    }
    for (const a of actReview) {
      if (!usedReview.has(a)) {
        s.review.falsePositives++;
        problems.push(`unexpected review flag ${a.code} at ${keyOf(a)}`);
      }
    }

    // Corrections must match exactly: type, total and approver.
    const usedCorr = new Set<number>();
    for (const e of sc.expected.corrections) {
      s.corrections.expected++;
      const idx = r.corrections.findIndex(
        (c, i) => !usedCorr.has(i) && c.type === e.type && c.totalCents === e.totalCents && c.approverRole === e.approverRole,
      );
      if (idx >= 0) {
        usedCorr.add(idx);
        s.corrections.matched++;
      } else {
        s.corrections.missedCorrections++;
        problems.push(`missing ${e.type} of ${e.totalCents}c for ${e.approverRole}`);
      }
    }
    r.corrections.forEach((c, i) => {
      if (!usedCorr.has(i)) {
        s.corrections.falseCorrections++;
        problems.push(`false ${c.type} of ${c.totalCents}c for ${c.approverRole}`);
      }
    });

    cases.push({ id: sc.id, title: sc.title, pass: problems.length === 0, problems, expectedLeakCents: caseExpectedLeak, foundLeakCents: caseFoundLeak });
  }

  s.leaks.recall = s.leaks.expected === 0 ? 1 : s.leaks.found / s.leaks.expected;

  if (s.corrections.falseCorrections > GATE.maxFalseCorrections) {
    s.gate.reasons.push(`${s.corrections.falseCorrections} false correction(s); the limit is ${GATE.maxFalseCorrections}`);
  }
  if (s.overbills.missed > GATE.maxMissedOverbills) {
    s.gate.reasons.push(`${s.overbills.missed} missed overbilling(s); the limit is ${GATE.maxMissedOverbills}`);
  }
  if (s.leaks.recall < GATE.minLeakRecall) {
    s.gate.reasons.push(`leak recall ${(s.leaks.recall * 100).toFixed(1)}% is below ${GATE.minLeakRecall * 100}%`);
  }
  s.gate.pass = s.gate.reasons.length === 0;
  return { score: s, results };
}

function describeNear(actual: Finding[], e: ExpectedFinding): string {
  const near = actual.find((a) => keyOf(a) === e.at);
  return near ? `; found ${near.code} for ${near.amountCents}c there instead` : "";
}

