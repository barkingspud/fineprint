/**
 * Loads the fictional demo customers into a HubSpot TEST account: a company per
 * customer, a deal per contract with its signed documents as notes, and the notes
 * and side letters the investigation cases rely on. Then it reads everything back
 * through the connector and checks it matches the demo data exactly.
 *
 *   HUBSPOT_ACCESS_TOKEN=... npm run hubspot:seed
 *   npm run hubspot:seed -- --only=s02,i01
 *   npm run hubspot:seed -- --check          # read back and compare only, no writes
 *
 * Safe to re-run: companies, deals and notes already there are skipped.
 * Use a developer test account, not a production portal.
 */
import { DEMO_SCENARIOS } from "../src/billing/demo";
import { ASSOC, HubSpotSource, MARK, htmlToText, textToHtml } from "../src/billing/hubspot";
import { canonical } from "../src/extract/verify";
import { contractCases } from "../evals/contracts";
import { INVESTIGATIONS } from "../evals/investigations";

const token = process.env.HUBSPOT_ACCESS_TOKEN;
if (!token) throw new Error("Set HUBSPOT_ACCESS_TOKEN (a private app token from a HubSpot developer test account).");
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const checkOnly = args.includes("--check");

// In this script a "customer id" is simply the customer's name.
const hs = new HubSpotSource({ accessToken: token, customerNames: async (name) => [name] });
const scenarios = DEMO_SCENARIOS.filter((s) => !only || only.includes(s.id));
const docsFor = new Map(contractCases(scenarios).map((c) => [c.scenarioId, c]));
const problems: string[] = [];

const assoc = (id: string, typeId: number) => [{ to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: typeId }] }];
/** Companies created this run. HubSpot's search index lags writes by a few seconds, so wait for these before reading back. */
const created: string[] = [];
const ts = (date: string) => `${date}T12:00:00.000Z`;

async function ensureCompany(name: string): Promise<string> {
  const found = await hs.findCompany(name);
  if (found) return found;
  const r = await hs.request<{ id: string }>("/crm/v3/objects/companies", { method: "POST", body: { properties: { name } } });
  console.log(`  company ${name} -> ${r.id}`);
  created.push(name);
  return r.id;
}

async function ensureDeal(companyId: string, dealname: string, closedate: string): Promise<string> {
  const existing = await hs.associated("companies", companyId, "deals");
  if (existing.length) {
    const deals = await hs.batchRead("deals", existing, ["dealname"]);
    const hit = deals.find((d) => d.properties.dealname === dealname);
    if (hit) return hit.id;
  }
  const r = await hs.request<{ id: string }>("/crm/v3/objects/deals", {
    method: "POST",
    body: { properties: { dealname, pipeline: "default", dealstage: "closedwon", closedate: ts(closedate) }, associations: assoc(companyId, ASSOC.dealToCompany) },
  });
  console.log(`  deal ${dealname} -> ${r.id}`);
  return r.id;
}

async function ensureNote(onType: "deals" | "companies", onId: string, firstLine: string, text: string, date: string) {
  const ids = await hs.associated(onType, onId, "notes");
  if (ids.length) {
    const notes = await hs.batchRead("notes", ids, ["hs_note_body"]);
    if (notes.some((n) => htmlToText(n.properties.hs_note_body ?? "").split("\n")[0]!.trim() === firstLine.trim())) return;
  }
  await hs.request("/crm/v3/objects/notes", {
    method: "POST",
    body: {
      properties: { hs_timestamp: ts(date), hs_note_body: textToHtml(`${firstLine}\n${text}`) },
      associations: assoc(onId, onType === "deals" ? ASSOC.noteToDeal : ASSOC.noteToCompany),
    },
  });
}

if (!checkOnly) {
  for (const sc of scenarios) {
    const c = docsFor.get(sc.id);
    console.log(`${sc.id} ${sc.customerName}`);
    const company = await ensureCompany(sc.customerName);
    if (c) {
      const deal = await ensureDeal(company, `${sc.customerName} · Master Services Agreement`, c.expected.effectiveDate);
      for (const d of c.documents) await ensureNote("deals", deal, `${MARK.contract} ${d.title}`, d.text, c.expected.effectiveDate);
    }
    for (const r of INVESTIGATIONS.find((i) => i.id === sc.id)?.context.crm ?? []) {
      const marker = r.signed && r.kind === "side_letter" ? `${MARK.sideLetter} ` : r.kind === "email_summary" ? `${MARK.email} ` : "";
      await ensureNote("companies", company, `${marker}${r.title}`, r.body, r.date);
    }
  }
}

for (const name of created) {
  for (let i = 0; !(await hs.findCompany(name)); i++) {
    if (i >= 30) throw new Error(`HubSpot search still can't find "${name}" after 60s.`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Read back through the connector and compare with the demo data.
let same = 0;
for (const sc of scenarios) {
  const expected = docsFor.get(sc.id);
  const contracts = await hs.listContracts(sc.customerName);
  const crm = await hs.crmRecords(sc.customerName);
  const issues: string[] = [];
  if (expected) {
    const got = contracts[0]?.documents ?? [];
    if (contracts.length !== 1) issues.push(`${contracts.length} contracts found, expected 1`);
    for (const d of expected.documents) {
      const g = got.find((x) => x.title === d.title);
      if (!g) issues.push(`document "${d.title}" missing`);
      else if (canonical(g.text) !== canonical(d.text)) issues.push(`document "${d.title}" text differs`);
    }
  }
  for (const r of INVESTIGATIONS.find((i) => i.id === sc.id)?.context.crm ?? []) {
    const g = crm.find((x) => x.title === r.title);
    if (!g) issues.push(`note "${r.title}" missing`);
    else if (canonical(g.body) !== canonical(r.body) || g.signed !== r.signed || g.kind !== r.kind) issues.push(`note "${r.title}" differs`);
  }
  if (issues.length) problems.push(`${sc.id}: ${issues.join("; ")}`);
  else same++;
}
console.log(`\nRead back ${scenarios.length} customers: ${same} match the demo data.`);
if (problems.length) {
  console.log(problems.map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
