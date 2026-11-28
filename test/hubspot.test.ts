import { describe, expect, it } from "vitest";
import { ASSOC, HubSpotSource, MARK, htmlToText, parseNote, textToHtml } from "../src/billing/hubspot";
import { canonical } from "../src/extract/verify";
import { contractCases } from "../evals/contracts";
import { INVESTIGATIONS } from "../evals/investigations";
import { SCENARIOS } from "../evals/scenarios";

/** An in-memory fake of the parts of the HubSpot CRM API the connector uses. */
function fakeHubSpot() {
  let next = 100;
  const objects: Record<string, Map<string, Record<string, string>>> = { companies: new Map(), deals: new Map(), notes: new Map() };
  const links: { from: string; fromId: string; to: string; toId: string }[] = [];
  const auths: string[] = [];
  const typeOf: Record<number, [string, string]> = { [ASSOC.dealToCompany]: ["deals", "companies"], [ASSOC.noteToDeal]: ["notes", "deals"], [ASSOC.noteToCompany]: ["notes", "companies"] };
  const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } });

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    auths.push(new Headers(init?.headers).get("authorization") ?? "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const p = url.pathname.split("/").filter(Boolean);
    if (p[1] === "v3" && p[4] === "search") {
      const v = body.filterGroups[0].filters[0].value.toLowerCase();
      return ok({ results: [...objects.companies!].filter(([, o]) => o.name!.toLowerCase() === v).map(([id, properties]) => ({ id, properties })) });
    }
    if (p[1] === "v3" && p[5] === "read") {
      const m = objects[p[3]!]!;
      return ok({ results: body.inputs.filter((i: { id: string }) => m.has(i.id)).map((i: { id: string }) => ({ id: i.id, properties: m.get(i.id) })) });
    }
    if (p[1] === "v3" && init?.method === "POST" && p.length === 4) {
      const id = String(next++);
      objects[p[3]!]!.set(id, body.properties);
      for (const a of body.associations ?? []) {
        const [from, to] = typeOf[a.types[0].associationTypeId]!;
        links.push({ from, fromId: id, to, toId: a.to.id }, { from: to, fromId: a.to.id, to: from, toId: id });
      }
      return ok({ id });
    }
    if (p[1] === "v4") {
      const [, , , from, fromId, , to] = p;
      return ok({ results: links.filter((l) => l.from === from && l.fromId === fromId && l.to === to).map((l) => ({ toObjectId: Number(l.toId) })) });
    }
    return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
  };

  const hs = new HubSpotSource({ accessToken: "pat-test", fetch: fetch as typeof globalThis.fetch, customerNames: async (id) => (id === "58" ? ["Bluebird Logistics", "Bluebird Logistics LLC"] : []) });
  const assoc = (id: string, t: number) => [{ to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: t }] }];
  const note = (on: string, t: number, text: string, date = "2026-06-20") =>
    hs.request<{ id: string }>("/crm/v3/objects/notes", { method: "POST", body: { properties: { hs_timestamp: `${date}T12:00:00Z`, hs_note_body: textToHtml(text) }, associations: assoc(on, t) } });
  return { hs, auths, note, assoc };
}

describe("HubSpot note text", () => {
  it("turns note HTML into text with line breaks and entities decoded", () => {
    expect(htmlToText("<div><p>Fees increase by 3% &amp; more</p><p>Line&nbsp;two<br>three &lt;x&gt;</p></div>")).toBe("Fees increase by 3% & more\nLine two\nthree <x>");
  });

  it("round-trips contract text exactly enough for quote checks", () => {
    for (const c of contractCases([...SCENARIOS, ...INVESTIGATIONS])) {
      for (const d of c.documents) {
        const back = parseNote(textToHtml(`${MARK.contract} ${d.title}\n${d.text}`));
        expect(back.title).toBe(d.title);
        expect(canonical(back.text)).toBe(canonical(d.text));
      }
    }
  });

  it("reads the marker only from the first line", () => {
    expect(parseNote(textToHtml(`${MARK.sideLetter} Discount extension\nBody`))).toEqual({ marker: "sideLetter", title: "Discount extension", text: "Body" });
    expect(parseNote(textToHtml(`Call notes\n${MARK.sideLetter} we'll sign one soon`)).marker).toBeUndefined();
  });
});

describe("HubSpot source", () => {
  it("finds contracts on the customer's deals and keeps notes and side letters for investigations", async () => {
    const { hs, auths, note, assoc } = fakeHubSpot();
    const company = (await hs.request<{ id: string }>("/crm/v3/objects/companies", { method: "POST", body: { properties: { name: "Bluebird Logistics LLC" } } })).id;
    const deal = (await hs.request<{ id: string }>("/crm/v3/objects/deals", { method: "POST", body: { properties: { dealname: "Bluebird MSA" }, associations: assoc(company, ASSOC.dealToCompany) } })).id;
    await note(deal, ASSOC.noteToDeal, `${MARK.contract} Master Services Agreement\nFees increase by four percent (4%) on each anniversary.`, "2025-03-01");
    await note(deal, ASSOC.noteToDeal, `${MARK.sideLetter} Increase deferred\nThe 2026 increase is deferred to July 1, 2026.`, "2026-02-20");
    await note(company, ASSOC.noteToCompany, "QBR\nThey may add a fourth site.", "2026-04-02");
    await note(company, ASSOC.noteToCompany, `${MARK.email} Renewal\nCustomer asked about pricing.`, "2026-05-01");

    // Matched through the customer's second name.
    const contracts = await hs.listContracts("58");
    expect(contracts).toEqual([
      { contractId: `hs-${deal}`, title: "Bluebird MSA", documents: [{ id: expect.stringMatching(/^note-/), title: "Master Services Agreement", text: "Fees increase by four percent (4%) on each anniversary." }] },
    ]);
    const crm = await hs.crmRecords("58");
    expect(crm.map((r) => [r.date, r.kind, r.signed, r.title])).toEqual([
      ["2026-02-20", "side_letter", true, "Increase deferred"],
      ["2026-04-02", "note", false, "QBR"],
      ["2026-05-01", "email_summary", false, "Renewal"],
    ]);
    expect(auths.every((a) => a === "Bearer pat-test")).toBe(true);
  });

  it("returns nothing for a customer with no matching company", async () => {
    const { hs } = fakeHubSpot();
    expect(await hs.listContracts("999")).toEqual([]);
    expect(await hs.crmRecords("999")).toEqual([]);
  });

  it("explains auth and scope failures", async () => {
    const hs = new HubSpotSource({
      accessToken: "bad",
      customerNames: async () => ["X"],
      fetch: (async () => new Response(JSON.stringify({ message: "This app hasn't been granted all required scopes" }), { status: 403 })) as unknown as typeof fetch,
    });
    await expect(hs.listContracts("1")).rejects.toThrow(/403.*missing a scope/);
  });
});
