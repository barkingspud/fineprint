/**
 * Loads the fictional demo customers into a QuickBooks SANDBOX company: customers,
 * items, every invoice, and the credit memos the investigation cases rely on.
 * Then it reads the invoices back through the connector and checks that the
 * review engine finds exactly what it finds on the demo data.
 *
 *   QBO_CLIENT_ID=... QBO_CLIENT_SECRET=... QBO_REFRESH_TOKEN=... QBO_REALM_ID=... npm run qbo:seed
 *   npm run qbo:seed -- --only=s02,i04     # some customers
 *   npm run qbo:seed -- --check            # read back and compare only, no writes
 *
 * Behind an HTTPS proxy (as in a cloud dev container), set NODE_USE_ENV_PROXY=1 so
 * Node's fetch uses it; otherwise the Intuit host lookups fail with ENOTFOUND.
 *
 * Safe to re-run: anything already there (matched by name or document number) is
 * skipped. Refuses to run against production. QuickBooks may rotate the refresh
 * token; the latest is kept in .qbo-tokens.json (ignored by Git).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DEMO_SCENARIOS } from "../src/billing/demo";
import { INVESTIGATIONS } from "../evals/investigations";
import { parsePolicy } from "../src/domain/policy";
import { reviewCustomer } from "../src/engine/review";
import { MemoryTokenStore, QboBillingSource, itemCode, type QboTokens } from "../src/billing/qbo";
import { AS_OF } from "../evals/scenarios";

const TOKEN_FILE = ".qbo-tokens.json";
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const checkOnly = args.includes("--check");
const { QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REFRESH_TOKEN, QBO_REALM_ID } = process.env;
if (process.env.QBO_ENVIRONMENT === "production") throw new Error("The seed script only runs against a sandbox company.");
if (!QBO_CLIENT_ID || !QBO_CLIENT_SECRET) throw new Error("Set QBO_CLIENT_ID and QBO_CLIENT_SECRET.");

let saved: QboTokens | undefined = existsSync(TOKEN_FILE) ? JSON.parse(readFileSync(TOKEN_FILE, "utf8")) : undefined;
if (saved && QBO_REALM_ID && saved.realmId !== QBO_REALM_ID) saved = undefined;
const initial = saved ?? (QBO_REFRESH_TOKEN && QBO_REALM_ID ? { realmId: QBO_REALM_ID, refreshToken: QBO_REFRESH_TOKEN } : undefined);
if (!initial) throw new Error("Set QBO_REFRESH_TOKEN and QBO_REALM_ID (from Intuit's OAuth Playground).");

class FileTokenStore extends MemoryTokenStore {
  override async save(t: QboTokens) {
    await super.save(t);
    writeFileSync(TOKEN_FILE, JSON.stringify({ realmId: t.realmId, refreshToken: t.refreshToken }), { mode: 0o600 });
  }
}
const qbo = new QboBillingSource({ clientId: QBO_CLIENT_ID, clientSecret: QBO_CLIENT_SECRET, environment: "sandbox", store: new FileTokenStore(initial) });

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const dollars = (c: number) => Math.round(c) / 100;
const scenarios = DEMO_SCENARIOS.filter((s) => !only || only.includes(s.id));

type Row = { Id: string; Name?: string; DisplayName?: string; Sku?: string; DocNumber?: string; TotalAmt?: number };

async function incomeAccount(): Promise<string> {
  const rows = await qbo.query<Row & { AccountType: string }>("Account", "AccountType = 'Income'");
  const pick = rows.find((r) => /services/i.test(r.Name ?? "")) ?? rows[0];
  if (!pick) throw new Error("The sandbox company has no income account.");
  return pick.Id;
}

const items = new Map<string, string>();
async function ensureItem(code: string, description: string, account: () => Promise<string>): Promise<string> {
  if (items.size === 0) for (const i of await qbo.query<Row>("Item")) items.set(itemCode({ Name: i.Name!, Sku: i.Sku }), i.Id);
  const hit = items.get(code);
  if (hit) return hit;
  const r = await qbo.request<{ Item: Row }>("item", {
    method: "POST",
    body: { Name: code, Description: description, Type: "Service", Taxable: false, IncomeAccountRef: { value: await account() } },
  });
  items.set(code, r.Item.Id);
  console.log(`  item ${code} -> ${r.Item.Id}`);
  return r.Item.Id;
}

async function ensureCustomer(name: string): Promise<string> {
  const found = await qbo.query<Row>("Customer", `DisplayName = '${q(name)}'`);
  if (found[0]) return found[0].Id;
  const r = await qbo.request<{ Customer: Row }>("customer", { method: "POST", body: { DisplayName: name, CompanyName: name } });
  console.log(`  customer ${name} -> ${r.Customer.Id}`);
  return r.Customer.Id;
}

async function exists(entity: "Invoice" | "CreditMemo", docNumber: string): Promise<boolean> {
  return (await qbo.query<Row>(entity, `DocNumber = '${q(docNumber)}'`)).length > 0;
}

let account: Promise<string> | undefined;
const getAccount = () => (account ??= incomeAccount());
const problems: string[] = [];

if (!checkOnly) {
  for (const sc of scenarios) {
    console.log(`${sc.id} ${sc.customerName}`);
    const customerId = await ensureCustomer(sc.customerName);
    for (const inv of sc.invoices) {
      if (inv.docNumber.length > 21) throw new Error(`Document number ${inv.docNumber} is too long for QuickBooks.`);
      if (await exists("Invoice", inv.docNumber)) continue;
      const lines: unknown[] = [];
      for (const l of inv.lines) {
        const code = l.itemCode ?? "ADJUSTMENT";
        lines.push({
          DetailType: "SalesItemLineDetail",
          Amount: dollars(l.amountCents),
          Description: l.description,
          SalesItemLineDetail: { ItemRef: { value: await ensureItem(code, l.description, getAccount) }, Qty: l.qty, UnitPrice: dollars(l.unitPriceCents), ServiceDate: inv.periodStart ?? inv.invoiceDate },
        });
      }
      if (inv.discountCents) lines.push({ DetailType: "DiscountLineDetail", Amount: dollars(inv.discountCents), DiscountLineDetail: { PercentBased: false } });
      const r = await qbo.request<{ Invoice: Row }>("invoice", {
        method: "POST",
        params: { requestid: `seed-${inv.docNumber}` },
        body: { CustomerRef: { value: customerId }, TxnDate: inv.invoiceDate, DocNumber: inv.docNumber, Line: lines, EmailStatus: "NotSet" },
      });
      if (Math.round((r.Invoice.TotalAmt ?? 0) * 100) !== inv.totalCents) problems.push(`${inv.docNumber}: QuickBooks total ${r.Invoice.TotalAmt}, expected ${dollars(inv.totalCents)}`);
    }
    // Credit memos the investigation cases rely on.
    const inv = INVESTIGATIONS.find((c) => c.id === sc.id);
    for (const b of inv?.context.billingRecords.filter((x) => x.type === "credit_memo") ?? []) {
      if (await exists("CreditMemo", b.id)) continue;
      const code = sc.invoices[0]!.lines[0]!.itemCode!;
      await qbo.request("creditmemo", {
        method: "POST",
        params: { requestid: `seed-${b.id}` },
        body: {
          CustomerRef: { value: customerId },
          TxnDate: b.date,
          DocNumber: b.id,
          PrivateNote: b.memo,
          Line: [{ DetailType: "SalesItemLineDetail", Amount: dollars(b.amountCents), Description: b.memo, SalesItemLineDetail: { ItemRef: { value: await ensureItem(code, code, getAccount) }, Qty: 1, UnitPrice: dollars(b.amountCents) } }],
        },
      });
      console.log(`  credit memo ${b.id}`);
    }
  }
}

// Read everything back through the connector and compare the review with the demo data.
const policy = parsePolicy(readFileSync("policy/review-policy.yaml", "utf8"));
const customers = await qbo.listCustomers();
let same = 0;
for (const sc of scenarios) {
  const c = customers.find((x) => x.name === sc.customerName);
  if (!c) {
    problems.push(`${sc.id}: customer not found in QuickBooks`);
    continue;
  }
  const invoices = await qbo.listInvoices(c.id);
  const terms = sc.terms.map((t) => ({ ...t, customerId: c.id }));
  const fromQbo = reviewCustomer({ customerId: c.id, terms, invoices, policy, asOf: AS_OF });
  const fromDemo = reviewCustomer({ customerId: c.id, terms, invoices: sc.invoices, policy, asOf: AS_OF });
  const sig = (r: typeof fromQbo) => r.findings.map((f) => `${f.code}:${f.amountCents}:${f.period ?? ""}`).sort().join("|");
  if (sig(fromQbo) === sig(fromDemo) && fromQbo.leakCents === fromDemo.leakCents && fromQbo.overbillCents === fromDemo.overbillCents) same++;
  else problems.push(`${sc.id}: review differs (QuickBooks ${dollars(fromQbo.leakCents)} under / ${dollars(fromQbo.overbillCents)} over; demo ${dollars(fromDemo.leakCents)} / ${dollars(fromDemo.overbillCents)})`);
}
console.log(`\nRead back ${scenarios.length} customers: ${same} review identically to the demo data.`);
if (problems.length) {
  console.log(problems.map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
