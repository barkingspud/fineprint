import { describe, expect, it } from "vitest";
import { MemoryTokenStore, QBO_TOKEN_URL, QboBillingSource, itemCode } from "../src/billing/qbo";
import type { CorrectionDraft } from "../src/domain/types";
import { D1TokenStore, connectionStatus, finishConnect, startConnect } from "../src/billing/qbo-store";
import { makeD1 } from "./d1-shim";

/** A tiny fake of the QuickBooks API: records requests and answers from fixtures. */
function fakeQbo() {
  const calls: { method: string; url: URL; body?: any; auth?: string }[] = [];
  let refreshes = 0;
  const items = [
    { Id: "1", Name: "Services", Type: "Service" },
    { Id: "7", Name: "Subscriptions:WMS-SITE", Description: "Warehouse management, per site", Type: "Service" },
    { Id: "8", Name: "Linen service", Sku: "LINEN-SVC", Type: "Service" },
  ];
  const invoice = {
    Id: "130",
    DocNumber: "1037",
    TxnDate: "2026-03-01",
    CustomerRef: { value: "58", name: "Bluebird Logistics" },
    TotalAmt: 3510.0,
    Balance: 3510.0,
    Line: [
      { Id: "1", DetailType: "SalesItemLineDetail", Amount: 3600.0, Description: "WMS, 3 sites", SalesItemLineDetail: { ItemRef: { value: "7", name: "Subscriptions:WMS-SITE" }, Qty: 3, UnitPrice: 1200, ServiceDate: "2026-03-01" } },
      { DetailType: "SubTotalLineDetail", Amount: 3600.0 },
      { DetailType: "DiscountLineDetail", Amount: 90.0, DiscountLineDetail: { PercentBased: true } },
    ],
  };
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" && headers.get("content-type") === "application/json" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url, body, auth: headers.get("authorization") ?? undefined });
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } });
    if (url.toString() === QBO_TOKEN_URL) {
      refreshes++;
      return ok({ access_token: `access-${refreshes}`, refresh_token: `refresh-${refreshes}`, expires_in: 3600, token_type: "bearer" });
    }
    if (url.pathname.endsWith("/query")) {
      const q = url.searchParams.get("query")!;
      if (q.startsWith("select * from Item")) return ok({ QueryResponse: { Item: items } });
      if (q.startsWith("select * from Invoice")) return ok({ QueryResponse: { Invoice: [invoice] } });
      if (q.startsWith("select * from Customer")) return ok({ QueryResponse: { Customer: [{ Id: "58", DisplayName: "Bluebird Logistics", CompanyName: "Bluebird Logistics LLC" }] } });
      if (q.startsWith("select * from CreditMemo")) return ok({ QueryResponse: { CreditMemo: [{ Id: "201", DocNumber: "CM-881", TxnDate: "2026-11-05", CustomerRef: { value: "58" }, TotalAmt: 186, PrivateNote: "Credit: May-Oct 2026 licence increase billed at 5%, contract allows 3%.", Line: [] }] } });
      return ok({ QueryResponse: {} });
    }
    if (url.pathname.endsWith("/invoice") && method === "POST") {
      const total = body.Line.reduce((s: number, l: { Amount: number }) => s + l.Amount, 0);
      return ok({ Invoice: { Id: "300", TxnDate: "2026-11-28", CustomerRef: body.CustomerRef, TotalAmt: total, Line: body.Line } });
    }
    if (url.pathname.endsWith("/creditmemo") && method === "POST") {
      return ok({ CreditMemo: { Id: "301", TxnDate: "2026-11-28", CustomerRef: body.CustomerRef, TotalAmt: 999, Line: body.Line } });
    }
    if (url.pathname.endsWith("/invoice/300")) return ok({ Invoice: { ...invoice, Id: "300", TotalAmt: 1152, Balance: 400 } });
    if (url.pathname.endsWith("/creditmemo/301")) return ok({ CreditMemo: { ...invoice, Id: "301", TotalAmt: 186, RemainingCredit: 0 } });
    return new Response(JSON.stringify({ Fault: { Error: [{ Message: "Object Not Found", Detail: "Something you're trying to use has been made inactive or is not found." }] } }), { status: 400 });
  };
  const store = new MemoryTokenStore({ realmId: "9341", refreshToken: "refresh-0" });
  const qbo = new QboBillingSource({ clientId: "id", clientSecret: "secret", environment: "sandbox", store, fetch: fetch as typeof globalThis.fetch });
  return { qbo, calls, store };
}

const draft = (type: CorrectionDraft["type"], totalCents: number, itemCode = "WMS-SITE"): CorrectionDraft => ({
  type,
  customerId: "58",
  contractId: "ctr-s02",
  termsVersion: 2,
  lines: [{ itemCode, description: "4% increase not applied, Mar-Oct 2026", amountCents: totalCents, findingIndex: 0 }],
  totalCents,
  approverRole: "controller",
  policyVersion: "2026.11.28-1",
});

describe("QuickBooks source", () => {
  it("refreshes the access token once, keeps the new refresh token, and sends it as a bearer token", async () => {
    const { qbo, calls, store } = fakeQbo();
    await qbo.listCustomers();
    await qbo.listCatalog();
    const tokenCalls = calls.filter((c) => c.url.toString() === QBO_TOKEN_URL);
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]!.auth).toBe(`Basic ${btoa("id:secret")}`);
    expect((await store.load())!.refreshToken).toBe("refresh-1");
    const api = calls.filter((c) => c.url.hostname === "sandbox-quickbooks.api.intuit.com");
    expect(api.every((c) => c.auth === "Bearer access-1" && c.url.pathname.startsWith("/v3/company/9341/"))).toBe(true);
  });

  it("maps invoices to cents, item codes and service dates, with the discount line separate", async () => {
    const { qbo, calls } = fakeQbo();
    const [inv] = await qbo.listInvoices("58", "2026-01-01");
    expect(inv).toEqual({
      id: "130",
      docNumber: "1037",
      customerId: "58",
      invoiceDate: "2026-03-01",
      periodStart: "2026-03-01",
      lines: [{ itemCode: "WMS-SITE", description: "WMS, 3 sites", qty: 3, unitPriceCents: 120000, amountCents: 360000 }],
      discountCents: 9000,
      totalCents: 351000,
    });
    const q = calls.find((c) => c.url.searchParams.get("query")?.includes("from Invoice"))!.url.searchParams.get("query");
    expect(q).toBe("select * from Invoice where CustomerRef = '58' and TxnDate >= '2026-01-01' STARTPOSITION 1 MAXRESULTS 1000");
  });

  it("uses an item's SKU, else its name without the category", () => {
    expect(itemCode({ Name: "Linen service", Sku: "LINEN-SVC" })).toBe("LINEN-SVC");
    expect(itemCode({ Name: "Subscriptions:WMS-SITE" })).toBe("WMS-SITE");
  });

  it("escapes quotes in query values", async () => {
    const { qbo, calls } = fakeQbo();
    await qbo.listInvoices("58' or '1'='1");
    expect(calls.find((c) => c.url.searchParams.get("query")?.includes("from Invoice"))!.url.searchParams.get("query")).toContain("CustomerRef = '58\\' or \\'1\\'=\\'1'");
  });

  it("creates an approved correction as an un-emailed invoice, idempotent on the correction id", async () => {
    const { qbo, calls } = fakeQbo();
    const { externalId } = await qbo.createCorrection(draft("supplemental_invoice", 115200), { correctionId: "cor_abc", approvedBy: "casey@example.com" });
    expect(externalId).toBe("300");
    const post = calls.find((c) => c.method === "POST" && c.url.pathname.endsWith("/invoice"))!;
    expect(post.url.searchParams.get("requestid")).toBe("cor_abc");
    expect(post.body.EmailStatus).toBe("NotSet");
    expect(post.body.Line[0]).toMatchObject({ Amount: 1152, SalesItemLineDetail: { ItemRef: { value: "7" }, Qty: 1, UnitPrice: 1152 } });
    expect(post.body.PrivateNote).toContain("cor_abc");
  });

  it("refuses an item code QuickBooks doesn't have, before writing anything", async () => {
    const { qbo, calls } = fakeQbo();
    await expect(qbo.createCorrection(draft("supplemental_invoice", 5000, "NOPE"), { correctionId: "cor_x", approvedBy: "c" })).rejects.toThrow(/No QuickBooks item matches NOPE/);
    expect(calls.some((c) => c.method === "POST" && !c.url.toString().startsWith(QBO_TOKEN_URL))).toBe(false);
  });

  it("flags a created document whose total doesn't match the approved amount", async () => {
    const { qbo } = fakeQbo();
    await expect(qbo.createCorrection(draft("credit_memo", 18600), { correctionId: "cor_y", approvedBy: "c" })).rejects.toThrow(/not 186/);
  });

  it("reads how much has been paid or applied", async () => {
    const { qbo } = fakeQbo();
    expect(await qbo.settledCents("300", "supplemental_invoice")).toBe(75200);
    expect(await qbo.settledCents("301", "credit_memo")).toBe(18600);
  });

  it("lists credit memos as billing records for investigations", async () => {
    const { qbo } = fakeQbo();
    expect(await qbo.billingRecords("58")).toEqual([
      { id: "CM-881", date: "2026-11-05", type: "credit_memo", amountCents: 18600, memo: "Credit: May-Oct 2026 licence increase billed at 5%, contract allows 3%." },
    ]);
  });

  it("reports QuickBooks errors by message, without the token", async () => {
    const { qbo } = fakeQbo();
    const err = await qbo.settledCents("999", "supplemental_invoice").catch((e: Error) => e);
    expect(String(err)).toMatch(/Object Not Found/);
    expect(String(err)).not.toMatch(/access-/);
  });
});

describe("QuickBooks connection", () => {
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const env = { QBO_CLIENT_ID: "id", QBO_CLIENT_SECRET: "secret", QBO_TOKEN_KEY: key };
  const controller = { email: "casey@example.com", role: "controller" as const };
  const tokenFetch = (async () =>
    new Response(JSON.stringify({ access_token: "a1", refresh_token: "refresh-token-plaintext", expires_in: 3600 }), { status: 200 })) as unknown as typeof fetch;

  it("only a controller or above can connect, and the state must be theirs", async () => {
    const db = makeD1();
    await expect(startConnect(db, env, "https://app/cb", { email: "sam@example.com", role: "billing_specialist" })).rejects.toThrow(/controller/);
    const url = new URL(await startConnect(db, env, "https://app/cb", controller));
    expect(url.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    const state = url.searchParams.get("state")!;
    const other = { email: "morgan@example.com", role: "cfo" as const };
    await expect(finishConnect(db, env, { code: "c", state, realmId: "9341" }, "https://app/cb", other, tokenFetch)).rejects.toThrow(/expired or wasn't started by you/);
    // A state is single-use, even after a failed attempt.
    await expect(finishConnect(db, env, { code: "c", state, realmId: "9341" }, "https://app/cb", controller, tokenFetch)).rejects.toThrow(/expired/);
  });

  it("stores the tokens encrypted, and reads them back with the key", async () => {
    const db = makeD1();
    const url = new URL(await startConnect(db, env, "https://app/cb", controller));
    await finishConnect(db, env, { code: "c", state: url.searchParams.get("state"), realmId: "9341" }, "https://app/cb", controller, tokenFetch);
    const row = await db.prepare("SELECT * FROM qbo_connection").first<Record<string, string>>();
    expect(row!.tokens_ciphertext).not.toContain("refresh-token-plaintext");
    expect(atob(row!.tokens_ciphertext!)).not.toContain("refresh-token-plaintext");
    expect((await new D1TokenStore(db, key).load())!.refreshToken).toBe("refresh-token-plaintext");
    const otherKey = btoa(String.fromCharCode(...new Uint8Array(32)));
    await expect(new D1TokenStore(db, otherKey).load()).rejects.toThrow();
    expect((await connectionStatus(db)).realmId).toBe("9341");
  });

  it("won't connect without a token key", async () => {
    await expect(startConnect(makeD1(), { ...env, QBO_TOKEN_KEY: undefined }, "https://app/cb", controller)).rejects.toThrow(/QBO_TOKEN_KEY/);
  });
});
