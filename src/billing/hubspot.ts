/**
 * HubSpot as the source of contracts and customer notes. Read-only.
 *
 * How records are laid out in HubSpot:
 *   - a company per customer, matched to the billing customer by name
 *   - a deal per contract; Fine Print's contract id is `hs-<deal id>`
 *   - each signed contract document is a note on its deal whose first line starts
 *     with "[Signed contract]", followed by the document's title; the rest is its text
 *   - a signed side letter is a note (on the company or a deal) whose first line
 *     starts with "[Signed side letter]"; it counts as signed for investigations
 *   - "[Email]" marks an email summary; any other note is a plain note, never signed
 *
 * The markers are a convention. Anyone who can write notes in HubSpot can write
 * one, so limit who can create "[Signed ...]" notes, or move signed documents to
 * an e-signature system and read them from there.
 */
import type { ContractDocument } from "../extract/extract";
import type { CrmRecord } from "../investigate/types";

export const HUBSPOT_API = "https://api.hubapi.com";
/** HubSpot-defined association type ids. */
export const ASSOC = { dealToCompany: 5, noteToDeal: 214, noteToCompany: 190 } as const;
export const MARK = { contract: "[Signed contract]", sideLetter: "[Signed side letter]", email: "[Email]" } as const;

export class HubSpotError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

interface HsObject {
  id: string;
  properties: Record<string, string | null | undefined>;
}

export interface HubSpotConfig {
  accessToken: string;
  fetch?: typeof fetch;
  /** The names a billing customer goes by (display name first), for matching to a HubSpot company. */
  customerNames: (customerId: string) => Promise<string[]>;
}

/** HubSpot note bodies are HTML. Turn one into plain text, keeping line breaks. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Plain text to note HTML: escaped, one line per <br>. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text.split("\n").map(esc).join("<br>");
}

export function parseNote(body: string): { marker?: keyof typeof MARK; title: string; text: string } {
  const plain = htmlToText(body);
  const nl = plain.indexOf("\n");
  const first = (nl < 0 ? plain : plain.slice(0, nl)).trim();
  const text = nl < 0 ? "" : plain.slice(nl + 1).trim();
  for (const [k, m] of Object.entries(MARK) as [keyof typeof MARK, string][]) {
    if (first.startsWith(m)) return { marker: k, title: first.slice(m.length).trim(), text };
  }
  return { title: first, text };
}

export class HubSpotSource {
  readonly name = "hubspot";
  private companies = new Map<string, Promise<string | undefined>>();

  constructor(private cfg: HubSpotConfig) {}

  async request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    let res: Response;
    // HubSpot rate-limits per second (search is the tightest), so back off and retry a 429 a few times.
    for (let attempt = 0; ; attempt++) {
      res = await (this.cfg.fetch ?? fetch)(`${HUBSPOT_API}${path}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${this.cfg.accessToken}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
      });
      if (res.status !== 429 || attempt >= 5) break;
      const wait = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 1000 * 2 ** attempt));
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as { message?: string }).message ?? "";
      } catch {
        /* not JSON */
      }
      const hint = res.status === 401 ? " The access token is missing, wrong or revoked." : res.status === 403 ? " The private app is missing a scope." : "";
      throw new HubSpotError(`HubSpot ${init.method ?? "GET"} ${path.split("?")[0]} failed (${res.status})${detail ? `: ${detail}` : ""}.${hint}`, res.status);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** The HubSpot company for a billing customer, by exact name (case-insensitive), trying each of its names. */
  companyFor(customerId: string): Promise<string | undefined> {
    let p = this.companies.get(customerId);
    if (!p) {
      p = (async () => {
        for (const name of await this.cfg.customerNames(customerId)) {
          const id = await this.findCompany(name);
          if (id) return id;
        }
        return undefined;
      })();
      this.companies.set(customerId, p);
    }
    return p;
  }

  async findCompany(name: string): Promise<string | undefined> {
    const r = await this.request<{ results: HsObject[] }>("/crm/v3/objects/companies/search", {
      method: "POST",
      body: { filterGroups: [{ filters: [{ propertyName: "name", operator: "EQ", value: name }] }], properties: ["name"], limit: 10 },
    });
    return r.results.find((c) => (c.properties.name ?? "").trim().toLowerCase() === name.trim().toLowerCase())?.id;
  }

  async associated(fromType: string, fromId: string, toType: string): Promise<string[]> {
    const ids: string[] = [];
    let after: string | undefined;
    do {
      const r = await this.request<{ results: { toObjectId: string | number }[]; paging?: { next?: { after: string } } }>(
        `/crm/v4/objects/${fromType}/${encodeURIComponent(fromId)}/associations/${toType}?limit=500${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      );
      ids.push(...r.results.map((x) => String(x.toObjectId)));
      after = r.paging?.next?.after;
    } while (after);
    return ids;
  }

  async batchRead(type: string, ids: string[], properties: string[]): Promise<HsObject[]> {
    const out: HsObject[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const r = await this.request<{ results: HsObject[] }>(`/crm/v3/objects/${type}/batch/read`, {
        method: "POST",
        body: { properties, inputs: ids.slice(i, i + 100).map((id) => ({ id })) },
      });
      out.push(...r.results);
    }
    return out;
  }

  private async notes(ids: string[]) {
    const rows = await this.batchRead("notes", [...new Set(ids)], ["hs_note_body", "hs_timestamp", "hubspot_owner_id"]);
    return rows
      .map((n) => ({ id: n.id, date: (n.properties.hs_timestamp ?? "").slice(0, 10), owner: n.properties.hubspot_owner_id ?? undefined, ...parseNote(n.properties.hs_note_body ?? "") }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  }

  // ---- ContractSource ----

  async listContracts(customerId: string): Promise<{ contractId: string; title?: string; documents: ContractDocument[] }[]> {
    const company = await this.companyFor(customerId);
    if (!company) return [];
    const dealIds = await this.associated("companies", company, "deals");
    const deals = dealIds.length ? await this.batchRead("deals", dealIds, ["dealname", "closedate"]) : [];
    const out = [];
    for (const d of deals) {
      const docs = (await this.notes(await this.associated("deals", d.id, "notes"))).filter((n) => n.marker === "contract");
      if (!docs.length) continue;
      out.push({ contractId: `hs-${d.id}`, title: d.properties.dealname ?? undefined, documents: docs.map((n) => ({ id: `note-${n.id}`, title: n.title, text: n.text })) });
    }
    return out;
  }

  // ---- for investigations ----

  /** Notes, email summaries and side letters on the customer's company and its deals. Contract documents are left out. */
  async crmRecords(customerId: string): Promise<CrmRecord[]> {
    const company = await this.companyFor(customerId);
    if (!company) return [];
    const dealIds = await this.associated("companies", company, "deals");
    const noteIds = [...(await this.associated("companies", company, "notes"))];
    for (const d of dealIds) noteIds.push(...(await this.associated("deals", d, "notes")));
    return (await this.notes(noteIds))
      .filter((n) => n.marker !== "contract")
      .map((n) => ({
        id: `hs-note-${n.id}`,
        date: n.date,
        author: n.owner ? `HubSpot user ${n.owner}` : "HubSpot",
        kind: n.marker === "sideLetter" ? "side_letter" : n.marker === "email" ? "email_summary" : "note",
        signed: n.marker === "sideLetter",
        title: n.title,
        body: n.text,
      }));
  }
}
