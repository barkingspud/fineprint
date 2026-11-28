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
4. **Correct.** Fine Print drafts supplemental invoices for leaks and credit memos
   for overcharges, routed to an approver by size. Nothing reaches a customer or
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

To score contract reading against the golden contracts (calls the Claude API):

```bash
ANTHROPIC_API_KEY=... npm run eval:extraction
```

## Architecture

| Part | Where | Notes |
|---|---|---|
| Review engine | `src/engine/` | Pure TypeScript, deterministic, no I/O |
| Contract reading | `src/extract/` | Claude with structured outputs; quotes checked against the document |
| Workflow and audit | `src/store/` | Cloudflare D1; hash-chained, append-only audit table |
| API and review screens | `src/worker/` | Cloudflare Worker behind Cloudflare Access (JWT verified) |
| Billing and contract sources | `src/billing/` | Demo data today; QuickBooks Online and HubSpot next |

## Status

Working: review engine, golden set and gate, contract reading, the confirm and
approve workflow, the audit log and the review screens on demo data. Next:
QuickBooks Online sandbox and HubSpot connectors, and a live extraction score.

## Security

Never commit keys. Local secrets go in `.dev.vars` (ignored by Git); deployed
secrets go in Cloudflare and GitHub secret settings.

## License

MIT
