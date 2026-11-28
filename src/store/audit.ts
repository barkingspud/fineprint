/**
 * Append-only, hash-chained audit log.
 *
 * Every row stores the hash of the row before it. Changing or deleting any
 * past row breaks the chain from that point, and verifyAuditChain() says where.
 * The database also refuses UPDATE and DELETE on the table (see migrations).
 */

export const GENESIS = "0".repeat(64);

export interface AuditEvent {
  seq: number;
  at: string;
  actor: string;
  action: string;
  subject: string;
  detail_json: string;
  prev_hash: string;
  hash: string;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function eventHash(prev: string, at: string, actor: string, action: string, subject: string, detail: string) {
  return sha256Hex([prev, at, actor, action, subject, detail].join("␟"));
}

export async function appendAudit(
  db: D1Database,
  e: { actor: string; action: string; subject: string; detail?: unknown; at?: string },
): Promise<AuditEvent> {
  const last = await db.prepare("SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1").first<{ hash: string }>();
  const prev = last?.hash ?? GENESIS;
  const at = e.at ?? new Date().toISOString();
  const detail = JSON.stringify(e.detail ?? {});
  const hash = await eventHash(prev, at, e.actor, e.action, e.subject, detail);
  const row = await db
    .prepare(
      "INSERT INTO audit_events (at, actor, action, subject, detail_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(at, e.actor, e.action, e.subject, detail, prev, hash)
    .first<AuditEvent>();
  return row!;
}

export async function verifyAuditChain(db: D1Database): Promise<{ ok: boolean; events: number; brokenAt?: number }> {
  const { results } = await db.prepare("SELECT * FROM audit_events ORDER BY seq").all<AuditEvent>();
  let prev = GENESIS;
  for (const r of results) {
    const expected = await eventHash(prev, r.at, r.actor, r.action, r.subject, r.detail_json);
    if (r.prev_hash !== prev || r.hash !== expected) return { ok: false, events: results.length, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, events: results.length };
}
