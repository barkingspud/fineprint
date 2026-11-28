/**
 * Who is calling. In production this is the email inside the Cloudflare Access
 * JWT, verified against the team's signing keys and the application audience.
 * A bare email header is never trusted, because anything reaching the Worker
 * another way could set it.
 */

export interface AccessEnv {
  /** e.g. "yourteam.cloudflareaccess.com" */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Access application's audience (AUD) tag. */
  ACCESS_AUD?: string;
  /** Local development only. When set, X-Dev-User may pick the user. Never set in production. */
  DEV_USER?: string;
}

interface Jwk extends JsonWebKey {
  kid: string;
}

let cache: { domain: string; keys: Jwk[]; at: number } | undefined;

async function keys(domain: string): Promise<Jwk[]> {
  if (cache && cache.domain === domain && Date.now() - cache.at < 10 * 60_000) return cache.keys;
  const r = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error(`Couldn't fetch Access signing keys (${r.status})`);
  const body = (await r.json()) as { keys: Jwk[] };
  cache = { domain, keys: body.keys, at: Date.now() };
  return body.keys;
}

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

export async function verifyAccessJwt(token: string, env: Required<Pick<AccessEnv, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">>): Promise<string> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("Malformed token");
  const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { kid: string; alg: string };
  if (header.alg !== "RS256") throw new Error("Unexpected algorithm");
  const jwk = (await keys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("Bad signature");
  const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as { aud: string | string[]; exp: number; iss: string; email?: string };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error("Wrong audience");
  if (claims.exp * 1000 < Date.now()) throw new Error("Expired");
  if (claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) throw new Error("Wrong issuer");
  if (!claims.email) throw new Error("No email in token");
  return claims.email;
}

/** Returns the caller's email, or undefined if they aren't authenticated. */
export async function callerEmail(req: Request, env: AccessEnv): Promise<string | undefined> {
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const token = req.headers.get("Cf-Access-Jwt-Assertion");
    if (!token) return undefined;
    try {
      return await verifyAccessJwt(token, { ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN, ACCESS_AUD: env.ACCESS_AUD });
    } catch {
      return undefined;
    }
  }
  if (env.DEV_USER) return req.headers.get("X-Dev-User") ?? env.DEV_USER;
  return undefined; // not configured: refuse everyone
}
