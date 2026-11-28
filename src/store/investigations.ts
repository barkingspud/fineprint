/**
 * Investigating a review run's exceptions, and re-drafting its corrections from
 * the findings that still stand.
 *
 * The investigator is passed in (the Claude agent in production, a scripted one
 * in tests). Whatever it says has already been through guard.ts; this module
 * only records it and re-drafts. Amounts always come from the original findings.
 */
import type { Policy } from "../domain/policy";
import type { ReviewResult } from "../domain/types";
import { draftCorrections } from "../engine/review";
import { exceptionsFrom, supportedFindingIndexes } from "../investigate/agent";
import type { Exception, Investigation } from "../investigate/types";
import { appendAudit } from "./audit";
import { insertCorrection, listTerms, newId, now, requireRole, WorkflowError, type Actor } from "./workflow";

export type Investigator = (x: Exception) => Promise<Investigation>;

export interface StoredInvestigation extends Investigation {
  id: string;
  runId: string;
  createdBy: string;
  createdAt: string;
}

export async function investigateRun(
  db: D1Database,
  runId: string,
  investigator: Investigator,
  policy: Policy,
  actor: Actor,
): Promise<{ investigations: StoredInvestigation[]; staleCorrectionIds: string[]; correctionIds: string[] }> {
  requireRole(actor, "billing_specialist", "Investigating exceptions");
  const run = await db
    .prepare("SELECT customer_id, contract_id, terms_version, policy_version, as_of, result_json FROM review_runs WHERE id = ?")
    .bind(runId)
    .first<{ customer_id: string; contract_id: string | null; terms_version: number | null; policy_version: string; as_of: string; result_json: string }>();
  if (!run) throw new WorkflowError("No such run.", 404);

  // Check everything that would make the work pointless before spending on model calls.
  const done = await db.prepare("SELECT COUNT(*) AS n FROM investigations WHERE run_id = ?").bind(runId).first<{ n: number }>();
  if (done && done.n > 0) throw new WorkflowError("This review has already been investigated.", 409);
  const terms = (await listTerms(db, run.customer_id)).find((t) => t.status === "confirmed" && t.contractId === run.contract_id);
  if (!terms || terms.version !== run.terms_version || policy.version !== run.policy_version)
    throw new WorkflowError("The terms or policy have changed since this review. Run the review again, then investigate.", 409);
  const { results: existing } = await db
    .prepare("SELECT id, status FROM corrections WHERE run_id = ?")
    .bind(runId)
    .all<{ id: string; status: string }>();
  if (existing.some((c) => c.status === "posted"))
    throw new WorkflowError("A correction from this review has already been posted. Investigate before posting.", 409);

  const result: ReviewResult = JSON.parse(run.result_json);
  const exceptions = exceptionsFrom(result);
  const investigations: Investigation[] = [];
  for (const x of exceptions) investigations.push(await investigator(x));

  const at = now();
  const stored: StoredInvestigation[] = investigations.map((inv) => ({ ...inv, id: newId("inv"), runId, createdBy: actor.email, createdAt: at }));
  const stmts: D1PreparedStatement[] = stored.map((inv) =>
    db
      .prepare(
        `INSERT INTO investigations (id, run_id, customer_id, code, finding_indexes, total_cents, verdict, proposed_json, final_json, overruled, checks_json, model, tool_calls, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        inv.id, runId, run.customer_id, inv.exception.code, JSON.stringify(inv.exception.findingIndexes), inv.exception.totalCents,
        inv.final.verdict, inv.proposed ? JSON.stringify(inv.proposed) : null, JSON.stringify(inv.final), inv.overruled ?? null,
        JSON.stringify(inv.evidenceChecks), inv.model ?? null, inv.toolCalls, actor.email, at,
      ),
  );

  // Re-draft only if something didn't stand. Otherwise the existing drafts are already right.
  const notSupported = stored.filter((i) => i.final.verdict !== "supported");
  const staleCorrectionIds: string[] = [];
  const correctionIds: string[] = [];
  if (notSupported.length > 0) {
    const reason = `Re-drafted after investigation: ${notSupported.length} exception(s) explained or escalated.`;
    for (const c of existing.filter((c) => c.status === "pending" || c.status === "approved")) {
      staleCorrectionIds.push(c.id);
      stmts.push(db.prepare("UPDATE corrections SET status = 'stale', stale_reason = ? WHERE id = ? AND status IN ('pending', 'approved')").bind(reason, c.id));
    }
    const ok = supportedFindingIndexes(stored);
    for (const draft of draftCorrections(result.findings, terms, policy, run.as_of, (_f, i) => ok.has(i))) {
      const { id, stmt } = insertCorrection(db, runId, draft, at);
      correctionIds.push(id);
      stmts.push(stmt);
    }
  }
  if (stmts.length) await db.batch(stmts);

  for (const id of staleCorrectionIds) {
    await appendAudit(db, { actor: actor.email, action: "correction.stale", subject: id, detail: { reason: "investigation", runId }, at });
  }
  await appendAudit(db, {
    actor: actor.email,
    action: "investigation.run",
    subject: runId,
    detail: {
      investigations: stored.map((i) => ({ id: i.id, code: i.exception.code, proposed: i.proposed?.verdict ?? null, final: i.final.verdict, overruled: i.overruled ?? null })),
      staleCorrections: staleCorrectionIds,
      corrections: correctionIds,
    },
    at,
  });
  return { investigations: stored, staleCorrectionIds, correctionIds };
}

export async function listInvestigations(db: D1Database, runId: string): Promise<StoredInvestigation[]> {
  const { results } = await db.prepare("SELECT * FROM investigations WHERE run_id = ? ORDER BY created_at, id").bind(runId).all<Record<string, string | number | null>>();
  const run = await db.prepare("SELECT result_json FROM review_runs WHERE id = ?").bind(runId).first<{ result_json: string }>();
  const findings: ReviewResult["findings"] = run ? JSON.parse(run.result_json).findings : [];
  return results.map((r) => {
    const indexes: number[] = JSON.parse(String(r.finding_indexes));
    const picked = indexes.map((i) => findings[i]!).filter(Boolean);
    return {
      id: String(r.id),
      runId,
      exception: { customerId: String(r.customer_id), code: r.code as Exception["code"], findingIndexes: indexes, findings: picked, totalCents: Number(r.total_cents) },
      proposed: r.proposed_json ? JSON.parse(String(r.proposed_json)) : undefined,
      final: JSON.parse(String(r.final_json)),
      overruled: r.overruled ? String(r.overruled) : undefined,
      evidenceChecks: JSON.parse(String(r.checks_json)),
      toolCalls: Number(r.tool_calls),
      model: r.model ? String(r.model) : undefined,
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
    };
  });
}
