/**
 * The human-in-the-loop workflow. Every state change goes through here and is
 * written to the audit log in the same step.
 *
 *   draft terms --(person confirms)--> confirmed terms --(review)--> pending corrections
 *   pending --(approver with enough authority)--> approved --(post to billing)--> posted
 *                                              \-> rejected
 */
import type { Policy } from "../domain/policy";
import type { ApproverRole, ContractTerms, CorrectionDraft, IssuedInvoice, ReviewResult } from "../domain/types";
import { reviewCustomer } from "../engine/review";
import type { DraftCheck } from "../extract/verify";
import { appendAudit } from "./audit";

export type Role = ApproverRole | "viewer";

export interface Actor {
  email: string;
  role: Role;
}

const RANK: Record<Role, number> = { viewer: -1, billing_specialist: 0, controller: 1, cfo: 2 };

export class WorkflowError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

export function requireRole(actor: Actor, min: ApproverRole, what: string) {
  if (RANK[actor.role] < RANK[min]) {
    throw new WorkflowError(`${what} needs the ${min.replace("_", " ")} role or higher.`, 403);
  }
}

// ---- terms ----------------------------------------------------------------

export interface StoredTerms {
  terms: ContractTerms;
  check?: DraftCheck;
  draftedBy: string;
  draftedAt: string;
}

/** Save drafted terms (from the model or a person's edit) as a new draft version. */
export async function saveDraftTerms(
  db: D1Database,
  terms: ContractTerms,
  opts: { draftedBy: string; check?: DraftCheck; actor: Actor },
): Promise<ContractTerms> {
  requireRole(opts.actor, "billing_specialist", "Saving draft terms");
  const last = await db
    .prepare("SELECT MAX(version) AS v FROM contract_terms WHERE contract_id = ?")
    .bind(terms.contractId)
    .first<{ v: number | null }>();
  const version = (last?.v ?? 0) + 1;
  const draft: ContractTerms = { ...terms, version, status: "draft", confirmedBy: undefined, confirmedAt: undefined };
  const at = now();
  await db
    .prepare(
      `INSERT INTO contract_terms (contract_id, version, customer_id, status, terms_json, check_json, drafted_by, drafted_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?)`,
    )
    .bind(draft.contractId, version, draft.customerId, JSON.stringify(draft), opts.check ? JSON.stringify(opts.check) : null, opts.draftedBy, at)
    .run();
  await appendAudit(db, {
    actor: opts.actor.email,
    action: "terms.drafted",
    subject: `${draft.contractId}@v${version}`,
    detail: { draftedBy: opts.draftedBy, problems: opts.check?.problems ?? [] },
    at,
  });
  return draft;
}

/**
 * A person confirms a draft. Unverified quotes block confirmation outright:
 * a term the contract doesn't contain must be fixed, not waved through.
 * Other open problems must be acknowledged explicitly.
 */
export async function confirmTerms(
  db: D1Database,
  contractId: string,
  version: number,
  actor: Actor,
  opts: { acknowledgeProblems?: boolean } = {},
): Promise<ContractTerms> {
  requireRole(actor, "billing_specialist", "Confirming terms");
  const row = await db
    .prepare("SELECT * FROM contract_terms WHERE contract_id = ? AND version = ?")
    .bind(contractId, version)
    .first<{ status: string; terms_json: string; check_json: string | null; drafted_by: string }>();
  if (!row) throw new WorkflowError("No such terms version.", 404);
  if (row.status !== "draft") throw new WorkflowError(`Version ${version} is ${row.status}, not a draft.`, 409);

  const check: DraftCheck | undefined = row.check_json ? JSON.parse(row.check_json) : undefined;
  const unverified = check?.quotes.filter((q) => !q.found) ?? [];
  if (unverified.length > 0) {
    throw new WorkflowError(
      `${unverified.length} term(s) quote text that isn't in the contract (${unverified.map((q) => q.path).join(", ")}). Correct them first.`,
      409,
    );
  }
  const open = check?.problems ?? [];
  if (open.length > 0 && !opts.acknowledgeProblems) {
    throw new WorkflowError(`Open problems must be acknowledged before confirming: ${open.join("; ")}`, 409);
  }

  const at = now();
  const terms: ContractTerms = { ...JSON.parse(row.terms_json), status: "confirmed", confirmedBy: actor.email, confirmedAt: at };
  const staled = await db
    .prepare("SELECT id FROM corrections WHERE contract_id = ? AND status IN ('pending', 'approved') AND terms_version <> ?")
    .bind(contractId, version)
    .all<{ id: string }>();
  const staleReason = `Terms for ${contractId} changed to v${version} after this correction was drafted. Run the review again.`;
  await db.batch([
    db
      .prepare(
        "UPDATE contract_terms SET status = 'superseded', terms_json = json_set(terms_json, '$.status', 'superseded') WHERE contract_id = ? AND status = 'confirmed'",
      )
      .bind(contractId),
    db
      .prepare("UPDATE corrections SET status = 'stale', stale_reason = ? WHERE contract_id = ? AND status IN ('pending', 'approved') AND terms_version <> ?")
      .bind(staleReason, contractId, version),
    db
      .prepare("UPDATE contract_terms SET status = 'confirmed', terms_json = ?, confirmed_by = ?, confirmed_at = ? WHERE contract_id = ? AND version = ?")
      .bind(JSON.stringify(terms), actor.email, at, contractId, version),
  ]);
  await appendAudit(db, {
    actor: actor.email,
    action: "terms.confirmed",
    subject: `${contractId}@v${version}`,
    detail: { acknowledgedProblems: open, staledCorrections: staled.results.map((r) => r.id) },
    at,
  });
  for (const { id } of staled.results) {
    await appendAudit(db, { actor: actor.email, action: "correction.stale", subject: id, detail: { reason: staleReason }, at });
  }
  return terms;
}

export async function listTerms(db: D1Database, customerId: string): Promise<ContractTerms[]> {
  const { results } = await db
    .prepare("SELECT terms_json FROM contract_terms WHERE customer_id = ? ORDER BY contract_id, version")
    .bind(customerId)
    .all<{ terms_json: string }>();
  return results.map((r) => JSON.parse(r.terms_json));
}

// ---- reviews and corrections ---------------------------------------------

export interface StoredCorrection {
  id: string;
  runId: string;
  status: "pending" | "approved" | "rejected" | "posted" | "stale";
  draft: CorrectionDraft;
  staleReason?: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  postedRef?: string;
}

export async function runReview(
  db: D1Database,
  input: { customerId: string; invoices: IssuedInvoice[]; policy: Policy; asOf: string; actor: Actor },
): Promise<{ runId: string; result: ReviewResult; correctionIds: string[] }> {
  requireRole(input.actor, "billing_specialist", "Running a review");
  const terms = await listTerms(db, input.customerId);
  const result = reviewCustomer({ customerId: input.customerId, terms, invoices: input.invoices, policy: input.policy, asOf: input.asOf });
  const runId = newId("run");
  const at = now();
  const stmts = [
    db
      .prepare(
        `INSERT INTO review_runs (id, customer_id, contract_id, terms_version, policy_version, as_of, leak_cents, overbill_cents, result_json, run_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(runId, input.customerId, result.contractId ?? null, result.termsVersion ?? null, result.policyVersion, input.asOf, result.leakCents, result.overbillCents, JSON.stringify(result), input.actor.email, at),
  ];
  const correctionIds: string[] = [];
  for (const c of result.corrections) {
    const { id, stmt } = insertCorrection(db, runId, c, at);
    correctionIds.push(id);
    stmts.push(stmt);
  }
  await db.batch(stmts);
  await appendAudit(db, {
    actor: input.actor.email,
    action: "review.run",
    subject: runId,
    detail: {
      customerId: input.customerId,
      termsVersion: result.termsVersion,
      policyVersion: result.policyVersion,
      findings: result.findings.length,
      leakCents: result.leakCents,
      overbillCents: result.overbillCents,
      corrections: correctionIds,
    },
    at,
  });
  return { runId, result, correctionIds };
}

/** A statement that inserts a pending correction, for use in a batch. */
export function insertCorrection(db: D1Database, runId: string, c: CorrectionDraft, at: string): { id: string; stmt: D1PreparedStatement } {
  const id = newId("cor");
  const stmt = db
    .prepare(
      `INSERT INTO corrections (id, run_id, customer_id, contract_id, terms_version, policy_version, type, total_cents, approver_role, status, draft_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(id, runId, c.customerId, c.contractId, c.termsVersion, c.policyVersion, c.type, c.totalCents, c.approverRole, JSON.stringify(c), at);
  return { id, stmt };
}

export async function getCorrection(db: D1Database, id: string): Promise<StoredCorrection | undefined> {
  const r = await db.prepare("SELECT * FROM corrections WHERE id = ?").bind(id).first<Record<string, string | null>>();
  if (!r) return undefined;
  return {
    id: r.id!,
    runId: r.run_id!,
    status: r.status as StoredCorrection["status"],
    draft: JSON.parse(r.draft_json!),
    decidedBy: r.decided_by ?? undefined,
    decidedAt: r.decided_at ?? undefined,
    decisionNote: r.decision_note ?? undefined,
    postedRef: r.posted_ref ?? undefined,
    staleReason: r.stale_reason ?? undefined,
  };
}

export async function listCorrections(db: D1Database, status?: StoredCorrection["status"]): Promise<StoredCorrection[]> {
  const q = status
    ? db.prepare("SELECT id FROM corrections WHERE status = ? ORDER BY created_at DESC").bind(status)
    : db.prepare("SELECT id FROM corrections ORDER BY created_at DESC");
  const { results } = await q.all<{ id: string }>();
  return (await Promise.all(results.map((r) => getCorrection(db, r.id)))).filter((c): c is StoredCorrection => Boolean(c));
}

/**
 * A correction is only valid against the exact terms and policy it was drafted from.
 * If either has changed since, it's marked stale (and audited) instead of being acted on.
 * This is checked at the moment of approval and again at posting, so an approval given
 * before a terms change can't be used to post afterwards.
 */
async function assertFresh(db: D1Database, c: StoredCorrection, policy: Policy, actor: Actor): Promise<void> {
  const current = await db
    .prepare("SELECT version FROM contract_terms WHERE contract_id = ? AND status = 'confirmed'")
    .bind(c.draft.contractId)
    .first<{ version: number }>();
  let reason: string | undefined;
  if (!current) reason = `Terms for ${c.draft.contractId} are no longer confirmed.`;
  else if (current.version !== c.draft.termsVersion)
    reason = `Drafted from terms v${c.draft.termsVersion}, but v${current.version} is now confirmed.`;
  else if (policy.version !== c.draft.policyVersion)
    reason = `Drafted under policy ${c.draft.policyVersion}, but policy ${policy.version} is now in force.`;
  if (!reason) return;

  const at = now();
  await db
    .prepare("UPDATE corrections SET status = 'stale', stale_reason = ? WHERE id = ? AND status IN ('pending', 'approved')")
    .bind(reason, c.id)
    .run();
  await appendAudit(db, { actor: actor.email, action: "correction.stale", subject: c.id, detail: { reason, wasStatus: c.status }, at });
  throw new WorkflowError(`This correction is out of date: ${reason} Run the review again.`, 409);
}

/**
 * An approver decides on a drafted correction.
 * - The approver's role must be at least the role the policy routed it to.
 * - With segregation of duties on, whoever confirmed the terms can't approve.
 * - Rejections need a reason.
 */
export async function decideCorrection(
  db: D1Database,
  id: string,
  decision: "approve" | "reject",
  actor: Actor,
  policy: Policy,
  note?: string,
): Promise<StoredCorrection> {
  const c = await getCorrection(db, id);
  if (!c) throw new WorkflowError("No such correction.", 404);
  if (c.status !== "pending") throw new WorkflowError(`This correction is already ${c.status}.`, 409);
  requireRole(actor, c.draft.approverRole, `Deciding a ${c.draft.type.replace("_", " ")} of this size`);
  if (decision === "reject" && !note?.trim()) throw new WorkflowError("Give a reason for rejecting.");
  await assertFresh(db, c, policy, actor);

  if (policy.controls.segregation_of_duties) {
    const t = await db
      .prepare("SELECT confirmed_by FROM contract_terms WHERE contract_id = ? AND version = ?")
      .bind(c.draft.contractId, c.draft.termsVersion)
      .first<{ confirmed_by: string | null }>();
    if (t?.confirmed_by && t.confirmed_by.toLowerCase() === actor.email.toLowerCase()) {
      throw new WorkflowError("You confirmed the terms this correction is based on, so someone else must approve it.", 403);
    }
  }

  const at = now();
  const status = decision === "approve" ? "approved" : "rejected";
  await db
    .prepare("UPDATE corrections SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'")
    .bind(status, actor.email, at, note ?? null, id)
    .run();
  await appendAudit(db, {
    actor: actor.email,
    action: `correction.${status}`,
    subject: id,
    detail: { type: c.draft.type, totalCents: c.draft.totalCents, routedTo: c.draft.approverRole, actorRole: actor.role, note },
    at,
  });
  return (await getCorrection(db, id))!;
}

/** Record that an approved correction was created in the billing system. Only approved ones can be. */
/** Check a correction can be posted right now. Call before creating anything in the billing system. */
export async function assertPostable(db: D1Database, id: string, policy: Policy, actor: Actor): Promise<StoredCorrection> {
  const c = await getCorrection(db, id);
  if (!c) throw new WorkflowError("No such correction.", 404);
  if (c.status !== "approved") throw new WorkflowError(`Only approved corrections can be posted; this one is ${c.status}.`, 409);
  await assertFresh(db, c, policy, actor);
  return c;
}

export async function markPosted(db: D1Database, id: string, postedRef: string, actor: Actor, policy: Policy): Promise<StoredCorrection> {
  const c = await assertPostable(db, id, policy, actor);
  const at = now();
  await db.prepare("UPDATE corrections SET status = 'posted', posted_ref = ? WHERE id = ?").bind(postedRef, id).run();
  await appendAudit(db, { actor: actor.email, action: "correction.posted", subject: id, detail: { postedRef }, at });
  return (await getCorrection(db, id))!;
}
