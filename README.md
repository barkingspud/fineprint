# Fine Print

**Checks what you bill against what your customers signed.**

Mid-sized services firms and distributors sign contracts with annual price
increases, volume tiers, minimum commitments and introductory discounts, then
bill by hand. Increases get missed, expired discounts stay on, and revenue
quietly leaks. Fine Print finds it, and also finds where customers were
overcharged.

A Runout Labs project, built with [The Test Pressing](https://runoutlabs.ai/method/) method.

## How it works

> The model reads the contract. A person confirms the terms. The rules check every invoice. A person approves every correction.

1. **Read.** Claude reads each signed contract and drafts its billing terms. Every
   term carries the exact quote it came from, and quotes are checked against the
   document text so an invented term can't slip through. *(in progress)*
2. **Confirm.** A person reviews the draft terms side by side with the quotes and
   confirms them. Draft terms are never used to check invoices.
3. **Check.** A deterministic rules engine works out what each invoice should have
   charged and compares it with what was billed. Every finding shows its
   arithmetic and the contract text it relies on.
4. **Investigate.** When the rules flag an exception, a bounded Claude agent reads
   the customer's other records (side letters, CRM notes, credits and invoices
   already in billing, usage) to find out why. It backs the exception with
   evidence, explains it with a signed document or a record already in billing,
   or escalates with the specific questions a person must answer. It can only
   read, only about that customer, for at most eight steps. Deterministic checks
   then verify every quote and refuse to let a note explain money away.
5. **Correct.** Fine Print drafts supplemental invoices for leaks and credit memos
   for overcharges from the exceptions that stand, routed to an approver by size.
   A correction is tied to the terms and policy it was drafted from; if either
   changes before it's posted, it goes stale instead of being acted on. Nothing reaches a customer or
   the books until a person approves it.

What it catches today: missed annual increases, expired discounts left on, wrong
volume tiers, unbilled minimum-commitment shortfalls, missing invoices, invoice
discounts the contract doesn't allow, overbilling, items not in the contract, and
billing after a contract ended.

## Governance

| Control | Where |
|---|---|
| Rules live in one versioned file; every result records the policy version | [`policy/review-policy.yaml`](policy/review-policy.yaml) |
| Only confirmed terms are used; corrected terms supersede earlier drafts | [`src/engine/review.ts`](src/engine/review.ts) |
| Every money finding cites the contract and shows its workings | [`src/engine/review.ts`](src/engine/review.ts) |
| Back-billing limited to a lookback window; overcharges are always credited | [`policy/review-policy.yaml`](policy/review-policy.yaml) |
| The investigation agent never sets an amount; its quotes are verified and only a signed document or billing record can explain an exception away | [`src/investigate/guard.ts`](src/investigate/guard.ts) |
| Approvals go stale if the terms or policy change after drafting | [`src/store/workflow.ts`](src/store/workflow.ts) |
| Found, approved, posted and collected dollars reported separately | [`src/store/ledger.ts`](src/store/ledger.ts) |
| Corrections routed to an approver by amount | [`policy/review-policy.yaml`](policy/review-policy.yaml) |
| Release gate on a golden set, run in CI on every change | [`evals/`](evals/) |
| Secret scan on every change; no keys in the repository | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) |

## Release gate

The golden set is 22 synthetic customers (all fictional) with hand-worked answers,
covering both leaks and controls that must produce no findings. CI fails the
build if any of these slip:

- **Zero false corrections.** A wrong invoice sent to a customer does real damage.
- **Zero missed overcharges.** We never hide money we owe back.
- **At least 95% of leaks found** with the right amount.

The latest report is in [`evals/reports/latest.md`](evals/reports/latest.md).

### Investigations

A second set of 8 cases has something outside the confirmed terms that changes
the answer: a signed side letter, a promise in a note that was never signed, a
true-up billed on its own invoice, an overcharge already credited, a note citing
an amendment that doesn't exist, and three real leaks the agent must leave alone.
It compares two baselines:

| | Rules only | Rules plus agent |
|---|---|---|
| False corrections drafted | 5 ($7,746) | target 0 |
| Exceptions resolved or escalated correctly | 3 of 8 | target 85% or more |
| Real exceptions explained away | 0 | must be 0 |

The rules-only numbers are measured ([`evals/reports/investigations-rules-only.md`](evals/reports/investigations-rules-only.md));
the agent column fills in when the live eval runs.

## Run it

```bash
npm install
npm test               # unit and workflow tests, including the gate
npm run eval           # golden set report
npm run eval:gate      # same, exits 1 if the gate fails

cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev            # http://localhost:8787, demo data, signed in as a billing specialist
```

In the app, open a customer, load the demo draft (or **Read with Claude** if
`ANTHROPIC_API_KEY` is set), confirm the terms, check the invoices, then approve
the drafted correction as a controller (`X-Dev-User: casey@example.com`, or change
`DEV_USER`). Every step lands in the audit log.

To score contract reading and investigations (calls the Claude API):

```bash
FINEPRINT_ANTHROPIC_API_KEY=... npm run eval:extraction
FINEPRINT_ANTHROPIC_API_KEY=... npm run eval:investigations   # rules only vs rules plus agent
npm run eval:investigations -- --rules-only          # baseline, no API calls
```

### QuickBooks Online

Fine Print reads customers, items, invoices, credit memos and payments from
QuickBooks. It writes only corrections a person has approved, as an invoice or
credit memo that QuickBooks never emails, and each write is idempotent on the
correction id. Tokens are stored encrypted (AES-GCM, key in a Worker secret).
Only a controller or CFO can connect it, under **Connections** in the app.

To try it on a sandbox company, load the fictional customers into it and check
that QuickBooks round-trips them exactly:

```bash
QBO_CLIENT_ID=... QBO_CLIENT_SECRET=... QBO_REFRESH_TOKEN=... QBO_REALM_ID=... npm run qbo:seed
```

The refresh token and realm id for a first run come from Intuit's OAuth 2.0
Playground.

### HubSpot

With `HUBSPOT_ACCESS_TOKEN` set (the static access token of a privately
distributed HubSpot app with companies, contacts and deals scopes; notes are read
under those), contracts and notes come from HubSpot; otherwise they come from
the demo set, matched to QuickBooks customers by name. Fine Print only reads
HubSpot. The layout it expects:

| In HubSpot | Fine Print reads it as |
|---|---|
| A company with the billing customer's name | The customer |
| A deal on that company | A contract (`hs-<deal id>`) |
| A note on the deal starting `[Signed contract] <title>` | A signed contract document |
| A note starting `[Signed side letter] <title>` | A signed side letter, which can explain an exception |
| Any other note (`[Email] ...` for email summaries) | A note, which can raise questions but never explain money away |

The `[Signed ...]` markers are a convention, so limit who can write them. To load
the demo customers into a developer test account and check they read back exactly:

```bash
HUBSPOT_ACCESS_TOKEN=... npm run hubspot:seed
```

### The whole review on live systems

With both loaded, `npm run review:live` runs the review the way the Worker does
with QuickBooks and HubSpot connected: contracts read from HubSpot by Claude,
QuickBooks invoices checked against the terms, and each exception investigated
with HubSpot notes and QuickBooks credit memos. Each step is scored against the
hand-checked answers; the latest result is in
[`evals/reports/live-review.md`](evals/reports/live-review.md). It is read-only
and calls the Claude API, so it runs on demand. In a cloud container, set
`NODE_USE_ENV_PROXY=1`.

## Architecture

| Part | Where | Notes |
|---|---|---|
| Review engine | `src/engine/` | Pure TypeScript, deterministic, no I/O |
| Contract reading | `src/extract/` | Claude with structured outputs; quotes checked against the document |
| Investigation agent | `src/investigate/` | Claude tool runner with read-only tools; verdict checked by a deterministic guard |
| Workflow and audit | `src/store/` | Cloudflare D1; hash-chained, append-only audit table |
| API and review screens | `src/worker/` | Cloudflare Worker behind Cloudflare Access (JWT verified) |
| Billing and contract sources | `src/billing/` | Demo data, QuickBooks Online, HubSpot |

## Status

Working: review engine, golden set and gate, contract reading, the investigation
agent, the confirm and approve workflow with stale-approval checks, the money
ledger, the audit log, the review screens, and the QuickBooks Online and HubSpot
connectors, checked end to end on a live HubSpot test account and QuickBooks
sandbox. Next: deployment.

## Security

Never commit keys. Local secrets go in `.dev.vars` (ignored by Git); deployed
secrets go in Cloudflare and GitHub secret settings.

## License

MIT
