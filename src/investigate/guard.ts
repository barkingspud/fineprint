/**
 * Deterministic checks on an investigation report. The agent proposes; these
 * rules decide what stands. They never change an amount.
 */
import type { IssuedInvoice } from "../domain/types";
import type { ContractDocument } from "../extract/extract";
import { canonical } from "../extract/verify";
import type { CustomerContext, Evidence, Exception, InvestigationReport } from "./types";

export interface EvidenceSources {
  documents: ContractDocument[];
  invoices: IssuedInvoice[];
  context: CustomerContext;
}

/**
 * A record exactly as the agent's tools showed it (pretty JSON). The agent may
 * quote a field from that view, such as `"unitPriceCents": 120000`, so the check
 * looks there as well as in the readable text. It still has to be the cited record.
 */
const shown = (v: unknown) => JSON.stringify(v, null, 1);

function sourceText(e: Evidence, s: EvidenceSources): string | undefined {
  switch (e.source) {
    case "contract":
      return s.documents.find((d) => d.id === e.ref)?.text;
    case "crm": {
      const r = s.context.crm.find((c) => c.id === e.ref);
      return r && `${r.title}\n${r.body}`;
    }
    case "billing": {
      const b = s.context.billingRecords.find((x) => x.id === e.ref);
      return b && `${b.memo}\n${shown(b)}`;
    }
    case "invoice": {
      const inv = s.invoices.find((i) => i.id === e.ref || i.docNumber === e.ref);
      return inv && `${inv.lines.map((l) => l.description).join("\n")}\n${shown(inv)}`;
    }
    case "usage": {
      const u = s.context.usage.filter((x) => x.period === e.ref || `${x.itemCode}@${x.period}` === e.ref);
      return u.map((x) => `${x.itemCode} ${x.period} ${x.qty} ${x.source}\n${shown(x)}`).join("\n") || undefined;
    }
  }
}

export function checkEvidence(evidence: Evidence[], s: EvidenceSources) {
  return evidence.map((e) => {
    const text = sourceText(e, s);
    return { evidence: e, found: Boolean(text && e.quote.trim() && canonical(text).includes(canonical(e.quote))) };
  });
}

/** Evidence strong enough to explain a finding away: a signed document, or a record already in billing. */
function isAuthoritative(e: Evidence, s: EvidenceSources): boolean {
  if (e.source === "contract" || e.source === "billing" || e.source === "invoice") return true;
  if (e.source === "crm") return s.context.crm.find((c) => c.id === e.ref)?.signed === true;
  return false;
}

export function guardReport(
  _exception: Exception,
  proposed: InvestigationReport | undefined,
  s: EvidenceSources,
): { final: InvestigationReport; overruled?: string; checks: ReturnType<typeof checkEvidence> } {
  if (!proposed) {
    return {
      final: {
        verdict: "escalate",
        explanation: "The investigation didn't finish within its limits.",
        evidence: [],
        questions: ["Review this exception by hand: the investigation didn't reach a conclusion."],
      },
      overruled: "No report was submitted.",
      checks: [],
    };
  }
  const checks = checkEvidence(proposed.evidence, s);
  const verified = checks.filter((c) => c.found).map((c) => c.evidence);
  const unverified = checks.filter((c) => !c.found);

  const escalate = (why: string, extra: string[] = []): ReturnType<typeof guardReport> => ({
    final: {
      verdict: "escalate",
      explanation: `${proposed.explanation} [Held for a person: ${why}]`,
      evidence: verified,
      questions: [...proposed.questions, ...extra].length ? [...proposed.questions, ...extra] : [why],
    },
    overruled: why,
    checks,
  });

  if (unverified.length > 0) {
    return escalate(
      `${unverified.length} quoted piece(s) of evidence weren't found in the records cited`,
      unverified.map((u) => `Check whether ${u.evidence.source} record ${u.evidence.ref} really says: "${u.evidence.quote}"`),
    );
  }
  if (proposed.verdict === "explained") {
    if (!verified.some((e) => isAuthoritative(e, s))) {
      return escalate("an exception can only be explained away by a signed document or a record already in billing, not by a note");
    }
  }
  if (proposed.verdict === "escalate" && proposed.questions.length === 0) {
    return { final: { ...proposed, questions: ["Review this exception: the investigation escalated without a specific question."] }, checks };
  }
  return { final: proposed, checks };
}
