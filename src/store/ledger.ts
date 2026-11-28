/**
 * The money ledger. Four numbers, kept apart on purpose, because each one
 * means something different and only the last one is real money:
 *
 *   found      what the latest review of each customer says is owed (or owed back)
 *   approved   corrections a person approved (including ones since posted)
 *   posted     corrections created in the billing system
 *   collected  what customers actually paid on posted supplemental invoices,
 *              or credits actually applied
 */
import type { BillingSource } from "../billing/source";
import { appendAudit } from "./audit";
import type { Actor } from "./workflow";

export interface DirectionTotals {
  foundCents: number;
  approvedCents: number;
  postedCents: number;
  collectedCents: number;
}

export interface Ledger {
  underbilled: DirectionTotals;
  overbilled: DirectionTotals;
  customersReviewed: number;
  pendingCents: number;
  rejectedCents: number;
  staleCents: number;
}

export async function ledger(db: D1Database): Promise<Ledger> {
  const found = await db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(leak_cents), 0) AS leak, COALESCE(SUM(overbill_cents), 0) AS over
       FROM review_runs r WHERE created_at = (SELECT MAX(created_at) FROM review_runs WHERE customer_id = r.customer_id)`,
    )
    .first<{ n: number; leak: number; over: number }>();
  const { results } = await db
    .prepare(
      `SELECT type, status, COALESCE(SUM(total_cents), 0) AS total, COALESCE(SUM(collected_cents), 0) AS collected
       FROM corrections GROUP BY type, status`,
    )
    .all<{ type: string; status: string; total: number; collected: number }>();

  const sum = (type: string, statuses: string[], field: "total" | "collected" = "total") =>
    results.filter((r) => r.type === type && statuses.includes(r.status)).reduce((s, r) => s + r[field], 0);
  const dir = (type: string, foundCents: number): DirectionTotals => ({
    foundCents,
    approvedCents: sum(type, ["approved", "posted"]),
    postedCents: sum(type, ["posted"]),
    collectedCents: sum(type, ["posted"], "collected"),
  });
  const all = (statuses: string[]) => results.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + r.total, 0);

  return {
    underbilled: dir("supplemental_invoice", found?.leak ?? 0),
    overbilled: dir("credit_memo", found?.over ?? 0),
    customersReviewed: found?.n ?? 0,
    pendingCents: all(["pending"]),
    rejectedCents: all(["rejected"]),
    staleCents: all(["stale"]),
  };
}

/** Ask the billing system what has been settled on each posted correction. Read-only there. */
export async function syncCollections(db: D1Database, billing: BillingSource, actor: Actor): Promise<{ checked: number; changed: number }> {
  const { results } = await db
    .prepare("SELECT id, type, posted_ref, total_cents, collected_cents FROM corrections WHERE status = 'posted' AND posted_ref IS NOT NULL")
    .all<{ id: string; type: "supplemental_invoice" | "credit_memo"; posted_ref: string; total_cents: number; collected_cents: number }>();
  let changed = 0;
  const at = new Date().toISOString();
  for (const c of results) {
    const settled = Math.min(await billing.settledCents(c.posted_ref, c.type), c.total_cents);
    if (settled !== c.collected_cents) {
      changed++;
      await db.prepare("UPDATE corrections SET collected_cents = ?, collected_checked_at = ? WHERE id = ?").bind(settled, at, c.id).run();
      await appendAudit(db, { actor: actor.email, action: "correction.collected", subject: c.id, detail: { from: c.collected_cents, to: settled, source: billing.name }, at });
    } else {
      await db.prepare("UPDATE corrections SET collected_checked_at = ? WHERE id = ?").bind(at, c.id).run();
    }
  }
  return { checked: results.length, changed };
}
