/**
 * QuickBooks Online as a billing source.
 *
 * Reads customers, items, invoices, credit memos and payments. Writes exactly two
 * things, and only for a correction a person has approved: an invoice or a credit
 * memo, created with EmailStatus "NotSet" so QuickBooks never emails it. Each write
 * carries the correction id as QuickBooks' `requestid`, so a retry can't create a
 * second document.
 *
 * Amounts from QuickBooks are decimal dollars; everything here is converted to
 * integer cents at the edge.
 */
import type { CorrectionDraft, Customer, IssuedInvoice, InvoiceLine } from "../domain/types";
import type { CatalogItem } from "../extract/extract";
import type { BillingRecord } from "../investigate/types";
import type { BillingSource } from "./source";

export const QBO_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const QBO_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
export const QBO_SCOPE = "com.intuit.quickbooks.accounting";
const API = { sandbox: "https://sandbox-quickbooks.api.intuit.com", production: "https://quickbooks.api.intuit.com" };
const MINOR_VERSION = "75";

export interface QboTokens {
  realmId: string;
  refreshToken: string;
  accessToken?: string;
  /** Epoch ms when the access token expires. */
  accessExpiresAt?: number;
}

/** Where tokens live between calls: D1 (encrypted) in the Worker, memory in scripts and tests. */
export interface QboTokenStore {
  load(): Promise<QboTokens | undefined>;
  /** QuickBooks may issue a new refresh token on every refresh; the latest must be kept. */
  save(tokens: QboTokens): Promise<void>;
}

export class MemoryTokenStore implements QboTokenStore {
  constructor(private tokens?: QboTokens) {}
  async load() {
    return this.tokens;
  }
  async save(t: QboTokens) {
    this.tokens = t;
  }
}

export interface QboConfig {
  clientId: string;
  clientSecret: string;
  environment: "sandbox" | "production";
  store: QboTokenStore;
  fetch?: typeof fetch;
}

export class QboError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const cents = (dollars: unknown): number => Math.round(Number(dollars ?? 0) * 100);
const dollars = (c: number): number => Math.round(c) / 100;
const basic = (id: string, secret: string) => `Basic ${btoa(`${id}:${secret}`)}`;

/** Exchange an authorization code (from the Connect QuickBooks redirect) for tokens. */
export async function exchangeCode(
  cfg: Pick<QboConfig, "clientId" | "clientSecret" | "fetch">,
  code: string,
  redirectUri: string,
  realmId: string,
): Promise<QboTokens> {
  const res = await (cfg.fetch ?? fetch)(QBO_TOKEN_URL, {
    method: "POST",
    headers: { authorization: basic(cfg.clientId, cfg.clientSecret), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }).toString(),
  });
  if (!res.ok) throw new QboError(`QuickBooks refused the sign-in (${res.status}).`, res.status);
  const t = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
  return { realmId, refreshToken: t.refresh_token, accessToken: t.access_token, accessExpiresAt: Date.now() + t.expires_in * 1000 };
}

// ---- QuickBooks entity shapes (only the fields used) ----------------------

interface Ref {
  value: string;
  name?: string;
}
interface QboLine {
  Id?: string;
  Amount?: number;
  Description?: string;
  DetailType: string;
  SalesItemLineDetail?: { ItemRef?: Ref; Qty?: number; UnitPrice?: number; ServiceDate?: string };
  DiscountLineDetail?: { PercentBased?: boolean };
}
interface QboTxn {
  Id: string;
  DocNumber?: string;
  TxnDate: string;
  CustomerRef: Ref;
  Line: QboLine[];
  TotalAmt: number;
  Balance?: number;
  RemainingCredit?: number;
  PrivateNote?: string;
  CustomerMemo?: { value: string };
}
interface QboItem {
  Id: string;
  Name: string;
  Sku?: string;
  Description?: string;
  Active?: boolean;
  Type?: string;
}
interface QboCustomer {
  Id: string;
  DisplayName: string;
  CompanyName?: string;
  FullyQualifiedName?: string;
}

export class QboBillingSource implements BillingSource {
  readonly name = "quickbooks";
  private items?: Promise<QboItem[]>;

  constructor(private cfg: QboConfig) {}

  // ---- auth and transport ----

  private async token(): Promise<QboTokens> {
    const t = await this.cfg.store.load();
    if (!t) throw new QboError("QuickBooks isn't connected.", 409);
    if (t.accessToken && t.accessExpiresAt && t.accessExpiresAt - 60_000 > Date.now()) return t;
    const res = await this.fetch(QBO_TOKEN_URL, {
      method: "POST",
      headers: { authorization: basic(this.cfg.clientId, this.cfg.clientSecret), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refreshToken }).toString(),
    });
    if (!res.ok) throw new QboError(`QuickBooks sign-in has expired or was revoked (${res.status}). Connect QuickBooks again.`, 401);
    const body = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
    const next: QboTokens = { realmId: t.realmId, refreshToken: body.refresh_token ?? t.refreshToken, accessToken: body.access_token, accessExpiresAt: Date.now() + body.expires_in * 1000 };
    await this.cfg.store.save(next);
    return next;
  }

  private get fetch() {
    return this.cfg.fetch ?? fetch;
  }

  async request<T>(path: string, init: { method?: string; body?: unknown; params?: Record<string, string> } = {}): Promise<T> {
    const t = await this.token();
    const url = new URL(`${API[this.cfg.environment]}/v3/company/${encodeURIComponent(t.realmId)}/${path}`);
    url.searchParams.set("minorversion", MINOR_VERSION);
    for (const [k, v] of Object.entries(init.params ?? {})) url.searchParams.set(k, v);
    const res = await this.fetch(url.toString(), {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${t.accessToken}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    if (!res.ok) {
      // QuickBooks returns {Fault: {Error: [{Message, Detail}]}}; surface the message, never the token.
      let detail = "";
      try {
        const f = (await res.json()) as { Fault?: { Error?: { Message?: string; Detail?: string }[] } };
        detail = f.Fault?.Error?.map((e) => [e.Message, e.Detail].filter(Boolean).join(": ")).join("; ") ?? "";
      } catch {
        /* not JSON */
      }
      throw new QboError(`QuickBooks ${init.method ?? "GET"} ${path.split("?")[0]} failed (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
    }
    return (await res.json()) as T;
  }

  /** Run a QuickBooks query, following pages. `select` must not include STARTPOSITION/MAXRESULTS. */
  async query<T>(entity: string, where = ""): Promise<T[]> {
    const out: T[] = [];
    const page = 1000;
    for (let start = 1; ; start += page) {
      const q = `select * from ${entity}${where ? ` where ${where}` : ""} STARTPOSITION ${start} MAXRESULTS ${page}`;
      const r = await this.request<{ QueryResponse: Record<string, T[] | number | undefined> }>("query", { params: { query: q } });
      const rows = (r.QueryResponse[entity] as T[] | undefined) ?? [];
      out.push(...rows);
      if (rows.length < page) return out;
    }
  }

  private allItems(): Promise<QboItem[]> {
    return (this.items ??= this.query<QboItem>("Item"));
  }

  // ---- BillingSource ----

  async listCustomers(): Promise<Customer[]> {
    const rows = await this.query<QboCustomer>("Customer", "Active = true");
    return rows.map((c) => ({
      id: c.Id,
      name: c.DisplayName,
      aliases: [c.CompanyName, c.FullyQualifiedName].filter((x): x is string => Boolean(x) && x !== c.DisplayName),
    }));
  }

  async listCatalog(): Promise<CatalogItem[]> {
    return (await this.allItems()).filter((i) => i.Active !== false && i.Type !== "Category").map((i) => ({ code: itemCode(i), description: i.Description || i.Name }));
  }

  async listInvoices(customerId: string, since?: string): Promise<IssuedInvoice[]> {
    const where = `CustomerRef = '${escapeQ(customerId)}'${since ? ` and TxnDate >= '${escapeQ(since)}'` : ""}`;
    const [rows, items] = await Promise.all([this.query<QboTxn>("Invoice", where), this.allItems()]);
    const byId = new Map(items.map((i) => [i.Id, i]));
    return rows.map((r) => toInvoice(r, byId));
  }

  /** Credit memos already in QuickBooks, for investigations ("was this already credited?"). */
  async billingRecords(customerId: string): Promise<BillingRecord[]> {
    const rows = await this.query<QboTxn>("CreditMemo", `CustomerRef = '${escapeQ(customerId)}'`);
    return rows.map((r) => ({
      id: r.DocNumber || r.Id,
      date: r.TxnDate,
      type: "credit_memo" as const,
      amountCents: cents(r.TotalAmt),
      memo: [r.PrivateNote, r.CustomerMemo?.value, ...r.Line.filter((l) => l.Description).map((l) => l.Description)].filter(Boolean).join("\n"),
    }));
  }

  async createCorrection(draft: CorrectionDraft, ref: { correctionId: string; approvedBy: string }): Promise<{ externalId: string }> {
    const items = await this.allItems();
    const lines = draft.lines.map((l) => {
      const item = items.find((i) => itemCode(i) === l.itemCode) ?? items.find((i) => i.Name === l.itemCode);
      if (!item) throw new QboError(`No QuickBooks item matches ${l.itemCode}. Add it in QuickBooks or fix the item code in the terms.`, 409);
      return {
        DetailType: "SalesItemLineDetail",
        Amount: dollars(l.amountCents),
        Description: l.description.slice(0, 4000),
        SalesItemLineDetail: { ItemRef: { value: item.Id }, Qty: 1, UnitPrice: dollars(l.amountCents) },
      };
    });
    const entity = draft.type === "credit_memo" ? "creditmemo" : "invoice";
    const body = {
      CustomerRef: { value: draft.customerId },
      Line: lines,
      EmailStatus: "NotSet",
      PrivateNote: `Fine Print correction ${ref.correctionId}, approved by ${ref.approvedBy}. Contract ${draft.contractId} terms v${draft.termsVersion}, policy ${draft.policyVersion}.`.slice(0, 4000),
    };
    const r = await this.request<Record<string, QboTxn>>(entity, { method: "POST", body, params: { requestid: ref.correctionId } });
    const created = r[draft.type === "credit_memo" ? "CreditMemo" : "Invoice"];
    if (!created) throw new QboError("QuickBooks didn't return the created document.");
    if (Math.abs(cents(created.TotalAmt) - draft.totalCents) > 1)
      throw new QboError(`QuickBooks created ${entity} ${created.Id} for ${created.TotalAmt}, not ${dollars(draft.totalCents)}. Check tax settings on it before sending.`);
    return { externalId: created.Id };
  }

  async settledCents(externalId: string, type: CorrectionDraft["type"]): Promise<number> {
    if (type === "credit_memo") {
      const { CreditMemo: c } = await this.request<{ CreditMemo: QboTxn }>(`creditmemo/${encodeURIComponent(externalId)}`);
      return cents(c.TotalAmt) - cents(c.RemainingCredit ?? c.TotalAmt);
    }
    const { Invoice: i } = await this.request<{ Invoice: QboTxn }>(`invoice/${encodeURIComponent(externalId)}`);
    return cents(i.TotalAmt) - cents(i.Balance ?? i.TotalAmt);
  }
}

/** The code Fine Print uses for an item: its SKU if it has one, else its name (without any category prefix). */
export function itemCode(i: Pick<QboItem, "Name" | "Sku">): string {
  return (i.Sku || i.Name.split(":").pop() || i.Name).trim();
}

function escapeQ(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function toInvoice(r: QboTxn, items: Map<string, QboItem>): IssuedInvoice {
  const lines: InvoiceLine[] = [];
  let discountCents = 0;
  let serviceDate: string | undefined;
  for (const l of r.Line) {
    if (l.DetailType === "SalesItemLineDetail" && l.SalesItemLineDetail) {
      const d = l.SalesItemLineDetail;
      const item = d.ItemRef ? items.get(d.ItemRef.value) : undefined;
      const qty = Number(d.Qty ?? 1);
      lines.push({
        itemCode: item ? itemCode(item) : d.ItemRef?.name?.split(":").pop(),
        description: l.Description ?? item?.Description ?? item?.Name ?? "",
        qty,
        unitPriceCents: d.UnitPrice !== undefined ? cents(d.UnitPrice) : qty ? Math.round(cents(l.Amount) / qty) : 0,
        amountCents: cents(l.Amount),
      });
      serviceDate ??= d.ServiceDate;
    } else if (l.DetailType === "DiscountLineDetail") {
      discountCents += cents(l.Amount);
    }
  }
  return {
    id: r.Id,
    docNumber: r.DocNumber ?? r.Id,
    customerId: r.CustomerRef.value,
    invoiceDate: r.TxnDate,
    periodStart: serviceDate,
    lines,
    discountCents,
    totalCents: cents(r.TotalAmt),
  };
}
