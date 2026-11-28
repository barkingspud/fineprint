import { afterEach, describe, expect, it, vi } from "vitest";
import { callerEmail } from "../src/worker/access";

const DOMAIN = "team.cloudflareaccess.com";
const AUD = "aud-123";
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

async function setup() {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }))));
  return async (claims: Record<string, unknown>) => {
    const h = enc({ alg: "RS256", kid: "k1" });
    const p = enc({ aud: [AUD], iss: `https://${DOMAIN}`, exp: Math.floor(Date.now() / 1000) + 600, email: "casey@example.com", ...claims });
    const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`)));
    return `${h}.${p}.${Buffer.from(sig).toString("base64url")}`;
  };
}
const req = (headers: Record<string, string>) => new Request("https://x/api/me", { headers });
const env = { ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD };

afterEach(() => vi.unstubAllGlobals());

describe("caller identity", () => {
  it("accepts a valid Access token", async () => {
    const sign = await setup();
    expect(await callerEmail(req({ "Cf-Access-Jwt-Assertion": await sign({}) }), env)).toBe("casey@example.com");
  });

  it("rejects the wrong audience, an expired token, or a tampered one", async () => {
    const sign = await setup();
    expect(await callerEmail(req({ "Cf-Access-Jwt-Assertion": await sign({ aud: ["other"] }) }), env)).toBeUndefined();
    expect(await callerEmail(req({ "Cf-Access-Jwt-Assertion": await sign({ exp: 1 }) }), env)).toBeUndefined();
    const t = await sign({});
    const [h, , s] = t.split(".");
    const forged = `${h}.${enc({ aud: [AUD], iss: `https://${DOMAIN}`, exp: 9e9, email: "cfo@example.com" })}.${s}`;
    expect(await callerEmail(req({ "Cf-Access-Jwt-Assertion": forged }), env)).toBeUndefined();
  });

  it("never trusts a bare email header", async () => {
    await setup();
    expect(await callerEmail(req({ "Cf-Access-Authenticated-User-Email": "cfo@example.com" }), env)).toBeUndefined();
    expect(await callerEmail(req({ "Cf-Access-Authenticated-User-Email": "cfo@example.com" }), {})).toBeUndefined();
  });

  it("uses the dev user only when DEV_USER is set", async () => {
    expect(await callerEmail(req({}), { DEV_USER: "sam@example.com" })).toBe("sam@example.com");
    expect(await callerEmail(req({ "X-Dev-User": "casey@example.com" }), { DEV_USER: "sam@example.com" })).toBe("casey@example.com");
  });
});
