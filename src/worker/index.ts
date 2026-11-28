/**
 * Fine Print on Cloudflare Workers.
 *
 * Identity comes from a verified Cloudflare Access token (see access.ts), and
 * roles come from the ROLES variable. Nothing in a request body or a bare
 * header decides who someone is or what they may do.
 */
import policyYaml from "../../policy/review-policy.yaml";
import { DEMO_SCENARIOS, DemoBillingSource } from "../billing/demo";
import { NameMatchedDemoContracts } from "../billing/matched";
import { HubSpotError, HubSpotSource } from "../billing/hubspot";
import { QboBillingSource, QboError } from "../billing/qbo";
import { connectionStatus, finishConnect, qboConfig, qboConfigured, startConnect, type QboEnv } from "../billing/qbo-store";
import type { BillingSource, ContextSource, ContractSource } from "../billing/source";
import { parsePolicy } from "../domain/policy";
import type { ContractTerms } from "../domain/types";
import { extractTerms } from "../extract/extract";
import { checkTermsQuotes } from "../extract/verify";
import { verifyAuditChain } from "../store/audit";
import { investigateRun, listInvestigations } from "../store/investigations";
import { ledger, syncCollections } from "../store/ledger";
import { investigate } from "../investigate/agent";
import {
  confirmTerms,
  decideCorrection,
  getCorrection,
  listCorrections,
  listTerms,
  markPosted,
  runReview,
  saveDraftTerms,
  WorkflowError,
  assertPostable,
  type Actor,
  type Role,
} from "../store/workflow";
import { APP_HTML } from "./ui";
import { callerEmail, type AccessEnv } from "./access";
import { pickConfirmedTerms } from "../engine/review";

async function demoTerms(customerId: string, contractId: string): Promise<ContractTerms | undefined> {
  const sc = DEMO_SCENARIOS.find((s) => `cus-${s.id}` === customerId);
  const t = sc && pickConfirmedTerms(sc.terms);
  return t && t.contractId === contractId ? structuredClone(t) : undefined;
}

export interface Env extends AccessEnv, QboEnv {
  /** "demo" (default) or "quickbooks". */
  BILLING_SOURCE?: string;
  /** Secret. With BILLING_SOURCE=quickbooks, contracts and notes come from HubSpot when this is set. */
  HUBSPOT_ACCESS_TOKEN?: string;
  DB: D1Database;
  /** JSON map of email to role, e.g. {"sam@example.com":"billing_specialist"}. Unlisted users are viewers. */
  ROLES?: string;
  /** Secret. Set with `wrangler secret put ANTHROPIC_API_KEY`. */
  ANTHROPIC_API_KEY?: string;
}

const policy = parsePolicy(policyYaml);

async function actorFrom(req: Request, env: Env): Promise<Actor | undefined> {
  const email = await callerEmail(req, env);
  if (!email) return undefined;
  let roles: Record<string, Role> = {};
  try {
    roles = env.ROLES ? JSON.parse(env.ROLES) : {};
  } catch {
    roles = {};
  }
  const lower = Object.fromEntries(Object.entries(roles).map(([k, v]) => [k.toLowerCase(), v]));
  return { email, role: lower[email.toLowerCase()] ?? "viewer" };
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8" } });

interface Sources {
  billing: BillingSource;
  contracts: ContractSource;
  crm: ContextSource;
  /** Golden-set terms for trying the flow without contract reading, when the customer is a demo one. */
  demoTerms: (customerId: string, contractId: string) => Promise<ContractTerms | undefined>;
}

function sources(env: Env): Sources {
  if (env.BILLING_SOURCE === "quickbooks") {
    // Invoices and credit memos from QuickBooks; contracts and notes from the demo set by name until a CRM is connected.
    const qbo = new QboBillingSource(qboConfig(env.DB, env));
    const matched = new NameMatchedDemoContracts(qbo);
    if (env.HUBSPOT_ACCESS_TOKEN) {
      // Contracts and notes from HubSpot; credit memos from QuickBooks; usage from the demo set until metering is connected.
      const hs = new HubSpotSource({ accessToken: env.HUBSPOT_ACCESS_TOKEN, customerNames: (id) => matched.customerNames(id) });
      const crm: ContextSource = {
        name: "hubspot+quickbooks",
        async customerContext(id) {
          const [records, billingRecords, demo] = await Promise.all([hs.crmRecords(id), qbo.billingRecords(id), matched.customerContext(id)]);
          return { crm: records, billingRecords, usage: demo.usage };
        },
      };
      return { billing: qbo, contracts: hs, crm, demoTerms: (c, k) => matched.demoTerms(c, k, true) };
    }
    return { billing: qbo, contracts: matched, crm: matched, demoTerms: (c, k) => matched.demoTerms(c, k) };
  }
  const demo = new DemoBillingSource();
  return { billing: demo, contracts: demo, crm: demo, demoTerms };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/" || path === "/index.html") {
      return new Response(APP_HTML, {
        headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" },
      });
    }
    if (!path.startsWith("/api/")) return new Response("Not found", { status: 404 });

    const actor = await actorFrom(req, env);
    if (!actor) return json({ error: "Sign in through Cloudflare Access." }, 401);
    const { billing, contracts, crm, demoTerms } = sources(env);
    const body = async <T>() => (req.method === "POST" ? ((await req.json().catch(() => ({}))) as T) : ({} as T));
    const parts = path.split("/").filter(Boolean).slice(1); // after "api"

    try {
      // GET /api/me
      if (parts[0] === "me") return json({ ...actor, policyVersion: policy.version, source: billing.name });

      // QuickBooks connection: status, start (controller or above), and Intuit's redirect back.
      if (parts[0] === "quickbooks") {
        const redirectUri = `${url.origin}/api/quickbooks/callback`;
        if (parts[1] === "status") return json({ configured: qboConfigured(env), active: env.BILLING_SOURCE === "quickbooks", ...(await connectionStatus(env.DB)) });
        if (parts[1] === "connect" && req.method === "POST") return json({ url: await startConnect(env.DB, env, redirectUri, actor) });
        if (parts[1] === "callback") {
          await finishConnect(env.DB, env, { code: url.searchParams.get("code"), state: url.searchParams.get("state"), realmId: url.searchParams.get("realmId") }, redirectUri, actor);
          return Response.redirect(`${url.origin}/#/settings`, 302);
        }
      }

      // GET /api/policy
      if (parts[0] === "policy") return json(policy);

      // GET /api/customers
      if (parts[0] === "customers" && parts.length === 1) {
        const customers = await billing.listCustomers();
        const { results } = await env.DB.prepare(
          `SELECT customer_id, MAX(CASE WHEN status='confirmed' THEN version END) AS confirmed,
                  MAX(CASE WHEN status='draft' THEN version END) AS draft
           FROM contract_terms GROUP BY customer_id`,
        ).all<{ customer_id: string; confirmed: number | null; draft: number | null }>();
        const runs = await env.DB.prepare(
          "SELECT customer_id, leak_cents, overbill_cents, created_at FROM review_runs r WHERE created_at = (SELECT MAX(created_at) FROM review_runs WHERE customer_id = r.customer_id)",
        ).all<{ customer_id: string; leak_cents: number; overbill_cents: number; created_at: string }>();
        return json(
          customers.map((c) => ({
            ...c,
            terms: results.find((r) => r.customer_id === c.id) ?? null,
            lastRun: runs.results.find((r) => r.customer_id === c.id) ?? null,
          })),
        );
      }

      // /api/customers/:id/...
      if (parts[0] === "customers" && parts[1]) {
        const customerId = decodeURIComponent(parts[1]);
        if (parts[2] === "terms") return json(await listTerms(env.DB, customerId));
        if (parts[2] === "contracts") return json(await contracts.listContracts(customerId));
        if (parts[2] === "invoices") return json(await billing.listInvoices(customerId));
        if (parts[2] === "runs") {
          const { results } = await env.DB.prepare("SELECT id, as_of, leak_cents, overbill_cents, terms_version, policy_version, run_by, created_at FROM review_runs WHERE customer_id = ? ORDER BY created_at DESC")
            .bind(customerId)
            .all();
          return json(results);
        }
        // POST /api/customers/:id/review {asOf}
        if (parts[2] === "review" && req.method === "POST") {
          const { asOf } = await body<{ asOf?: string }>();
          const invoices = await billing.listInvoices(customerId);
          const out = await runReview(env.DB, { customerId, invoices, policy, asOf: asOf ?? new Date().toISOString().slice(0, 10), actor });
          return json(out);
        }
        // POST /api/customers/:id/draft {contractId, mode: "read" | "demo"}
        //   read: Claude reads the signed documents and drafts terms (needs ANTHROPIC_API_KEY)
        //   demo: load the golden-set answer as a DRAFT, for trying the flow without an API key
        if (parts[2] === "draft" && req.method === "POST") {
          const { contractId, mode } = await body<{ contractId: string; mode?: "read" | "demo" }>();
          const contract = (await contracts.listContracts(customerId)).find((c) => c.contractId === contractId);
          if (!contract) throw new WorkflowError("No such contract.", 404);
          if (mode === "demo") {
            const golden = await demoTerms(customerId, contractId);
            if (!golden) throw new WorkflowError("No demo terms for this contract.", 404);
            const check = checkTermsQuotes(contract.documents.map((d) => d.text).join("\n\n"), golden);
            const saved = await saveDraftTerms(env.DB, golden, { draftedBy: "demo-golden-set", check, actor });
            return json({ terms: saved, check, unresolved: [] });
          }
          if (!env.ANTHROPIC_API_KEY) throw new WorkflowError("Contract reading isn't set up: ANTHROPIC_API_KEY is missing.", 503);
          const { default: Anthropic } = await import("@anthropic-ai/sdk");
          const r = await extractTerms(
            { customerId, contractId, documents: contract.documents, catalog: await billing.listCatalog() },
            { client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) },
          );
          const saved = await saveDraftTerms(env.DB, r.terms, { draftedBy: r.model, check: r.check, actor });
          return json({ terms: saved, check: r.check, unresolved: r.draft.unresolved, usage: r.usage });
        }
      }

      // POST /api/terms  (a person enters or edits terms; quotes are checked against the contract)
      if (parts[0] === "terms" && parts.length === 1 && req.method === "POST") {
        const terms = await body<ContractTerms>();
        const contract = (await contracts.listContracts(terms.customerId)).find((c) => c.contractId === terms.contractId);
        if (!contract) throw new WorkflowError("No such contract.", 404);
        const check = checkTermsQuotes(contract.documents.map((d) => d.text).join("\n\n"), terms);
        return json(await saveDraftTerms(env.DB, terms, { draftedBy: actor.email, check, actor }));
      }

      // POST /api/terms/:contractId/:version/confirm {acknowledgeProblems}
      if (parts[0] === "terms" && parts[3] === "confirm" && req.method === "POST") {
        const { acknowledgeProblems } = await body<{ acknowledgeProblems?: boolean }>();
        return json(await confirmTerms(env.DB, decodeURIComponent(parts[1]!), Number(parts[2]), actor, { acknowledgeProblems }));
      }

      // GET /api/terms/:contractId/:version/check
      if (parts[0] === "terms" && parts[3] === "check") {
        const row = await env.DB.prepare("SELECT check_json FROM contract_terms WHERE contract_id = ? AND version = ?")
          .bind(decodeURIComponent(parts[1]!), Number(parts[2]))
          .first<{ check_json: string | null }>();
        return json(row?.check_json ? JSON.parse(row.check_json) : null);
      }

      // POST /api/runs/:id/investigate: the agent looks into each exception; corrections are
      // re-drafted from the findings that still stand. Needs ANTHROPIC_API_KEY.
      if (parts[0] === "runs" && parts[1] && parts[2] === "investigate" && req.method === "POST") {
        if (!env.ANTHROPIC_API_KEY) throw new WorkflowError("Investigation isn't set up: ANTHROPIC_API_KEY is missing.", 503);
        const run = await env.DB.prepare("SELECT customer_id, contract_id FROM review_runs WHERE id = ?").bind(parts[1]).first<{ customer_id: string; contract_id: string | null }>();
        if (!run) throw new WorkflowError("No such run.", 404);
        const terms = pickConfirmedTerms(await listTerms(env.DB, run.customer_id));
        if (!terms) throw new WorkflowError("No confirmed terms for this customer.", 409);
        const [allContracts, invoices, context] = await Promise.all([
          contracts.listContracts(run.customer_id),
          billing.listInvoices(run.customer_id),
          crm.customerContext(run.customer_id),
        ]);
        const documents = allContracts.find((c) => c.contractId === run.contract_id)?.documents ?? [];
        const { default: Anthropic } = await import("@anthropic-ai/sdk");
        const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
        return json(await investigateRun(env.DB, parts[1], (exception) => investigate({ exception, terms, documents, invoices, context }, { client }), policy, actor));
      }

      // GET /api/runs/:id
      if (parts[0] === "runs" && parts[1]) {
        const row = await env.DB.prepare("SELECT * FROM review_runs WHERE id = ?").bind(parts[1]).first<{ result_json: string }>();
        if (!row) throw new WorkflowError("No such run.", 404);
        return json({ ...row, result: JSON.parse(row.result_json), result_json: undefined, investigations: await listInvestigations(env.DB, parts[1]) });
      }

      // GET /api/corrections?status=pending
      if (parts[0] === "corrections" && parts.length === 1) {
        const status = url.searchParams.get("status") as "pending" | "approved" | "rejected" | "posted" | "stale" | null;
        return json(await listCorrections(env.DB, status ?? undefined));
      }
      if (parts[0] === "corrections" && parts[1]) {
        const id = parts[1];
        if (parts[2] === "decision" && req.method === "POST") {
          const { decision, note } = await body<{ decision: "approve" | "reject"; note?: string }>();
          if (decision !== "approve" && decision !== "reject") throw new WorkflowError("decision must be approve or reject");
          return json(await decideCorrection(env.DB, id, decision, actor, policy, note));
        }
        if (parts[2] === "post" && req.method === "POST") {
          // Re-check freshness before touching the billing system, then record the posting.
          const c = await assertPostable(env.DB, id, policy, actor);
          const { externalId } = await billing.createCorrection(c.draft, { correctionId: id, approvedBy: c.decidedBy! });
          return json(await markPosted(env.DB, id, externalId, actor, policy));
        }
        const c = await getCorrection(env.DB, id);
        return c ? json(c) : json({ error: "No such correction." }, 404);
      }

      // GET /api/ledger: found, approved, posted and collected, kept apart
      if (parts[0] === "ledger") return json(await ledger(env.DB));

      // POST /api/collections/sync: read what's been paid or applied in the billing system
      if (parts[0] === "collections" && parts[1] === "sync" && req.method === "POST") {
        if (actor.role === "viewer") throw new WorkflowError("Viewers can't sync collections.", 403);
        return json(await syncCollections(env.DB, billing, actor));
      }

      // GET /api/audit, /api/audit/verify
      if (parts[0] === "audit") {
        if (parts[1] === "verify") return json(await verifyAuditChain(env.DB));
        const { results } = await env.DB.prepare("SELECT * FROM audit_events ORDER BY seq DESC LIMIT 200").all();
        return json(results);
      }

      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof WorkflowError) return json({ error: e.message }, e.status);
      if (e instanceof HubSpotError) return json({ error: e.message }, 502);
      if (e instanceof QboError) return json({ error: e.message }, e.status === 409 ? 409 : 502);
      console.error(e);
      return json({ error: "Something went wrong. It has been logged." }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
