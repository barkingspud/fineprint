/**
 * Keeping the QuickBooks connection in D1, encrypted, and the Connect QuickBooks flow.
 *
 * Tokens are sealed with AES-GCM under QBO_TOKEN_KEY (a Worker secret, 32 random
 * bytes in base64). Without the key, nothing is stored and nothing connects.
 */
import { appendAudit } from "../store/audit";
import { WorkflowError, newId, now, requireRole, type Actor } from "../store/workflow";
import { QBO_AUTHORIZE_URL, QBO_SCOPE, exchangeCode, type QboConfig, type QboTokenStore, type QboTokens } from "./qbo";

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function importKey(keyB64: string | undefined): Promise<CryptoKey> {
  if (!keyB64) throw new WorkflowError("QuickBooks isn't set up: QBO_TOKEN_KEY is missing.", 503);
  const raw = unb64(keyB64);
  if (raw.length !== 32) throw new WorkflowError("QBO_TOKEN_KEY must be 32 bytes, base64-encoded.", 503);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(keyB64: string | undefined, value: unknown): Promise<{ iv: string; ciphertext: string }> {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { iv: b64(iv), ciphertext: b64(ct) };
}

export async function unseal<T>(keyB64: string | undefined, iv: string, ciphertext: string): Promise<T> {
  const key = await importKey(keyB64);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(ciphertext));
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}

export class D1TokenStore implements QboTokenStore {
  constructor(
    private db: D1Database,
    private keyB64: string | undefined,
  ) {}

  async load(): Promise<QboTokens | undefined> {
    const r = await this.db.prepare("SELECT tokens_iv, tokens_ciphertext FROM qbo_connection WHERE id = 1").first<{ tokens_iv: string; tokens_ciphertext: string }>();
    return r ? unseal<QboTokens>(this.keyB64, r.tokens_iv, r.tokens_ciphertext) : undefined;
  }

  async save(tokens: QboTokens): Promise<void> {
    const { iv, ciphertext } = await seal(this.keyB64, tokens);
    await this.db
      .prepare("UPDATE qbo_connection SET tokens_iv = ?, tokens_ciphertext = ?, realm_id = ?, updated_at = ? WHERE id = 1")
      .bind(iv, ciphertext, tokens.realmId, now())
      .run();
  }
}

export interface QboEnv {
  QBO_CLIENT_ID?: string;
  QBO_CLIENT_SECRET?: string;
  QBO_TOKEN_KEY?: string;
  QBO_ENVIRONMENT?: "sandbox" | "production";
}

export function qboConfigured(env: QboEnv): boolean {
  return Boolean(env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET && env.QBO_TOKEN_KEY);
}

function needConfig(env: QboEnv) {
  if (!qboConfigured(env)) throw new WorkflowError("QuickBooks isn't set up: QBO_CLIENT_ID, QBO_CLIENT_SECRET and QBO_TOKEN_KEY are needed.", 503);
}

/** Step 1: a controller or above starts the connection. Returns the Intuit sign-in URL. */
export async function startConnect(db: D1Database, env: QboEnv, redirectUri: string, actor: Actor): Promise<string> {
  needConfig(env);
  requireRole(actor, "controller", "Connecting QuickBooks");
  const state = newId("st");
  await db.prepare("DELETE FROM oauth_states WHERE created_at < ?").bind(new Date(Date.now() - 15 * 60_000).toISOString()).run();
  await db.prepare("INSERT INTO oauth_states (state, created_by, created_at) VALUES (?, ?, ?)").bind(state, actor.email, now()).run();
  const u = new URL(QBO_AUTHORIZE_URL);
  u.searchParams.set("client_id", env.QBO_CLIENT_ID!);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", QBO_SCOPE);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  return u.toString();
}

/** Step 2: Intuit redirects back. The state must be fresh and belong to the same person. */
export async function finishConnect(
  db: D1Database,
  env: QboEnv,
  params: { code?: string | null; state?: string | null; realmId?: string | null },
  redirectUri: string,
  actor: Actor,
  fetchImpl?: typeof fetch,
): Promise<{ realmId: string }> {
  needConfig(env);
  requireRole(actor, "controller", "Connecting QuickBooks");
  if (!params.code || !params.state || !params.realmId) throw new WorkflowError("QuickBooks didn't return a sign-in code.", 400);
  const st = await db.prepare("SELECT created_by, created_at FROM oauth_states WHERE state = ?").bind(params.state).first<{ created_by: string; created_at: string }>();
  await db.prepare("DELETE FROM oauth_states WHERE state = ?").bind(params.state).run();
  if (!st || st.created_by !== actor.email || Date.parse(st.created_at) < Date.now() - 15 * 60_000)
    throw new WorkflowError("This QuickBooks sign-in link has expired or wasn't started by you. Start again.", 400);

  const tokens = await exchangeCode({ clientId: env.QBO_CLIENT_ID!, clientSecret: env.QBO_CLIENT_SECRET!, fetch: fetchImpl }, params.code, redirectUri, params.realmId);
  const { iv, ciphertext } = await seal(env.QBO_TOKEN_KEY, tokens);
  const at = now();
  await db
    .prepare(
      `INSERT INTO qbo_connection (id, realm_id, environment, tokens_iv, tokens_ciphertext, connected_by, connected_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET realm_id = excluded.realm_id, environment = excluded.environment, tokens_iv = excluded.tokens_iv,
         tokens_ciphertext = excluded.tokens_ciphertext, connected_by = excluded.connected_by, connected_at = excluded.connected_at, updated_at = excluded.updated_at`,
    )
    .bind(params.realmId, env.QBO_ENVIRONMENT ?? "sandbox", iv, ciphertext, actor.email, at, at)
    .run();
  await appendAudit(db, { actor: actor.email, action: "quickbooks.connected", subject: params.realmId, detail: { environment: env.QBO_ENVIRONMENT ?? "sandbox" }, at });
  return { realmId: params.realmId };
}

export async function connectionStatus(db: D1Database): Promise<{ connected: boolean; realmId?: string; environment?: string; connectedBy?: string; connectedAt?: string }> {
  const r = await db.prepare("SELECT realm_id, environment, connected_by, connected_at FROM qbo_connection WHERE id = 1").first<Record<string, string>>();
  return r ? { connected: true, realmId: r.realm_id, environment: r.environment, connectedBy: r.connected_by, connectedAt: r.connected_at } : { connected: false };
}

export function qboConfig(db: D1Database, env: QboEnv): QboConfig {
  return {
    clientId: env.QBO_CLIENT_ID!,
    clientSecret: env.QBO_CLIENT_SECRET!,
    environment: env.QBO_ENVIRONMENT ?? "sandbox",
    store: new D1TokenStore(db, env.QBO_TOKEN_KEY),
  };
}
