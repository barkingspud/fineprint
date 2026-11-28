/**
 * The QuickBooks sandbox client the scripts share. Reads QBO_* from the environment;
 * QuickBooks may rotate the refresh token, so the latest is kept in .qbo-tokens.json
 * (ignored by Git). Refuses to run against production.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MemoryTokenStore, QboBillingSource, type QboTokens } from "../src/billing/qbo";

const TOKEN_FILE = ".qbo-tokens.json";

class FileTokenStore extends MemoryTokenStore {
  override async save(t: QboTokens) {
    await super.save(t);
    writeFileSync(TOKEN_FILE, JSON.stringify({ realmId: t.realmId, refreshToken: t.refreshToken }), { mode: 0o600 });
  }
}

export function sandboxQbo(): QboBillingSource {
  const { QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REFRESH_TOKEN, QBO_REALM_ID } = process.env;
  if (process.env.QBO_ENVIRONMENT === "production") throw new Error("The scripts only run against a sandbox company.");
  if (!QBO_CLIENT_ID || !QBO_CLIENT_SECRET) throw new Error("Set QBO_CLIENT_ID and QBO_CLIENT_SECRET.");
  let saved: QboTokens | undefined = existsSync(TOKEN_FILE) ? JSON.parse(readFileSync(TOKEN_FILE, "utf8")) : undefined;
  if (saved && QBO_REALM_ID && saved.realmId !== QBO_REALM_ID) saved = undefined;
  const initial = saved ?? (QBO_REFRESH_TOKEN && QBO_REALM_ID ? { realmId: QBO_REALM_ID, refreshToken: QBO_REFRESH_TOKEN } : undefined);
  if (!initial) throw new Error("Set QBO_REFRESH_TOKEN and QBO_REALM_ID (from Intuit's OAuth Playground).");
  return new QboBillingSource({ clientId: QBO_CLIENT_ID, clientSecret: QBO_CLIENT_SECRET, environment: "sandbox", store: new FileTokenStore(initial) });
}
