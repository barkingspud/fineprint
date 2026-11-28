// The review screens: one self-contained page, no build step, no external requests.
export const APP_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fine Print</title>
<style>
  :root {
    --bg: #f7f6f3; --panel: #ffffff; --ink: #1d1d1b; --muted: #6b6a66; --line: #e3e1db;
    --accent: #2f5d50; --accent-ink: #ffffff; --leak: #a3471b; --leak-bg: #fbeee6;
    --over: #6b3fa0; --over-bg: #f1ebf8; --ok: #2f6b3a; --ok-bg: #e8f3ea; --warn: #8a6d00; --warn-bg: #fbf4d9;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #161615; --panel: #1f1f1d; --ink: #ecebe7; --muted: #a09e97; --line: #34332f;
      --accent: #7fb8a6; --accent-ink: #10201b; --leak: #f0a07a; --leak-bg: #3a2418;
      --over: #c4a5ee; --over-bg: #2c2238; --ok: #8fd19b; --ok-bg: #1d3121; --warn: #e8cf6a; --warn-bg: #362f12;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
  header { display: flex; align-items: center; gap: 24px; padding: 14px 24px; border-bottom: 1px solid var(--line); background: var(--panel); position: sticky; top: 0; z-index: 2; flex-wrap: wrap; }
  header b { font-size: 17px; letter-spacing: .02em; }
  nav a { color: var(--muted); text-decoration: none; margin-right: 18px; }
  nav a.on { color: var(--ink); font-weight: 600; }
  .who { margin-left: auto; color: var(--muted); font-size: 13px; }
  main { max-width: 1180px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 28px 0 10px; }
  .sub { color: var(--muted); margin: 0 0 20px; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px; }
  table { width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); font-weight: 600; }
  tr:last-child td { border-bottom: 0; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  a { color: var(--accent); }
  .pill { display: inline-block; padding: 1px 8px; border-radius: 99px; font-size: 12px; font-weight: 600; white-space: nowrap; }
  .leak { color: var(--leak); background: var(--leak-bg); } .overbill { color: var(--over); background: var(--over-bg); }
  .review, .draft, .pending { color: var(--warn); background: var(--warn-bg); }
  .ok, .confirmed, .approved, .posted { color: var(--ok); background: var(--ok-bg); }
  .rejected, .superseded, .stale, .explained { color: var(--muted); background: var(--line); }
  .supported { color: var(--leak); background: var(--leak-bg); } .escalate { color: var(--warn); background: var(--warn-bg); }
  button { font: inherit; border: 1px solid var(--line); background: var(--panel); color: var(--ink); padding: 7px 14px; border-radius: 8px; cursor: pointer; }
  button.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
  .doc { white-space: pre-wrap; font: 13px/1.6 Georgia, serif; max-height: 560px; overflow: auto; }
  mark { background: var(--ok-bg); color: inherit; border-radius: 3px; padding: 0 2px; }
  mark.bad { background: var(--leak-bg); }
  .quote { font: 13px/1.5 Georgia, serif; color: var(--muted); border-left: 3px solid var(--line); padding-left: 10px; margin: 6px 0; }
  .workings { font: 12px/1.5 var(--mono); color: var(--muted); margin: 6px 0 0; padding-left: 16px; }
  .kpi { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 8px; }
  .kpi div { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 12px 16px; min-width: 160px; }
  .kpi span { display: block; color: var(--muted); font-size: 12px; } .kpi b { font-size: 20px; font-variant-numeric: tabular-nums; }
  .err { color: var(--leak); background: var(--leak-bg); padding: 10px 14px; border-radius: 8px; margin: 12px 0; }
  .note { color: var(--muted); font-size: 13px; }
  input, textarea { font: inherit; padding: 7px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: var(--ink); }
  code { font: 12px var(--mono); }
</style>
</head>
<body>
<header>
  <b>Fine Print</b>
  <nav><a href="#/" data-nav="customers">Customers</a><a href="#/queue" data-nav="queue">Approvals</a><a href="#/audit" data-nav="audit">Audit log</a><a href="#/settings" data-nav="settings">Connections</a></nav>
  <span class="who" id="who"></span>
</header>
<main id="app"><p class="sub">Loading…</p></main>
<script>
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (c) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const ROLE = { billing_specialist: "Billing specialist", controller: "Controller", cfo: "CFO", viewer: "Viewer" };
let me = null;

async function api(path, opts = {}) {
  const r = await fetch("/api" + path, { headers: { "content-type": "application/json" }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
function show(html) { $("#app").innerHTML = html; }
function fail(e) { const d = document.createElement("div"); d.className = "err"; d.textContent = e.message; $("#app").prepend(d); window.scrollTo(0, 0); }

async function customers() {
  const [list, l] = await Promise.all([api("/customers"), api("/ledger")]);
  const u = l.underbilled, o = l.overbilled;
  show(\`<h1>Customers</h1><p class="sub">Each contract's terms are drafted, confirmed by a person, then every invoice is checked against them.</p>
  <div class="kpi"><div><span>Reviewed</span><b>\${l.customersReviewed} of \${list.length}</b></div>
    <div><span>Under-billed found</span><b>\${money(u.foundCents)}</b></div><div><span>Approved</span><b>\${money(u.approvedCents)}</b></div>
    <div><span>Posted to billing</span><b>\${money(u.postedCents)}</b></div><div><span>Collected</span><b>\${money(u.collectedCents)}</b></div></div>
  <div class="kpi"><div><span>Over-billed found</span><b>\${money(o.foundCents)}</b></div><div><span>Credits approved</span><b>\${money(o.approvedCents)}</b></div>
    <div><span>Credits posted</span><b>\${money(o.postedCents)}</b></div><div><span>Credits applied</span><b>\${money(o.collectedCents)}</b></div></div>
  <p class="note">Only "Collected" is money in the bank. Found is what the latest review says; approved and posted are steps on the way.</p>
  <table><tr><th>Customer</th><th>Terms</th><th>Last review</th><th class="num">Under-billed</th><th class="num">Over-billed</th></tr>
  \${list.map((c) => \`<tr><td><a href="#/c/\${esc(c.id)}">\${esc(c.name)}</a></td>
    <td>\${c.terms?.confirmed ? \`<span class="pill confirmed">confirmed v\${c.terms.confirmed}</span>\` : c.terms?.draft ? \`<span class="pill draft">draft v\${c.terms.draft}</span>\` : '<span class="note">none yet</span>'}</td>
    <td>\${c.lastRun ? esc(c.lastRun.created_at.slice(0, 16).replace("T", " ")) : '<span class="note">not reviewed</span>'}</td>
    <td class="num">\${c.lastRun ? money(c.lastRun.leak_cents) : ""}</td><td class="num">\${c.lastRun ? money(c.lastRun.overbill_cents) : ""}</td></tr>\`).join("")}</table>\`);
}

function highlight(text, quotes) {
  let html = esc(text);
  for (const q of quotes) {
    const needle = esc(q.quote);
    if (needle && html.includes(needle)) html = html.replace(needle, \`<mark>\${needle}</mark>\`);
  }
  return html;
}

function termsTable(t, check) {
  const found = (path) => { const q = check?.quotes?.find((x) => x.path === path); return q ? (q.found ? '<span class="pill ok">quote found</span>' : '<span class="pill leak">quote NOT in contract</span>') : ""; };
  const rows = [];
  t.items.forEach((i, n) => rows.push(\`<tr><td>Price</td><td><b>\${esc(i.description)}</b> <code>\${esc(i.itemCode)}</code><br>\${money(i.unitPriceCents)} per \${esc(i.unit)}\${i.tiers ? "<br>Tiers: " + i.tiers.map((x) => \`\${x.fromQty}+ at \${money(x.unitPriceCents)}\`).join(", ") : ""}<div class="quote">\${esc(i.source.quote)}</div></td><td>\${found("items[" + n + "]")}</td></tr>\`));
  t.escalators.forEach((e, n) => rows.push(\`<tr><td>Increase</td><td>\${e.pct}% a year from \${esc(e.firstIncreaseDate)}<div class="quote">\${esc(e.source.quote)}</div></td><td>\${found("escalators[" + n + "]")}</td></tr>\`));
  t.discounts.forEach((d, n) => rows.push(\`<tr><td>Discount</td><td>\${esc(d.description)}: \${d.pct}% from \${esc(d.startDate)} to \${esc(d.endDate)}<div class="quote">\${esc(d.source.quote)}</div></td><td>\${found("discounts[" + n + "]")}</td></tr>\`));
  t.minimums.forEach((m, n) => rows.push(\`<tr><td>Minimum</td><td>\${money(m.amountCents)} per \${esc(m.period)}<div class="quote">\${esc(m.source.quote)}</div></td><td>\${found("minimums[" + n + "]")}</td></tr>\`));
  return \`<table><tr><th>Term</th><th>What it says</th><th>Check</th></tr>
    <tr><td>Dates</td><td>From \${esc(t.effectiveDate)}\${t.endDate ? " to " + esc(t.endDate) : ", no end date"}\${t.autoRenews ? ", renews automatically" : ""}; billed \${esc(t.billingFrequency)}</td><td></td></tr>\${rows.join("")}</table>\`;
}

async function customer(id) {
  const [all, contracts, runs] = await Promise.all([api(\`/customers/\${id}/terms\`), api(\`/customers/\${id}/contracts\`), api(\`/customers/\${id}/runs\`)]);
  const name = (await api("/customers")).find((c) => c.id === id)?.name ?? id;
  const contract = contracts[0];
  const latest = all[all.length - 1];
  const check = latest ? await api(\`/terms/\${latest.contractId}/\${latest.version}/check\`) : null;
  const confirmed = all.find((t) => t.status === "confirmed");
  const canAct = me.role !== "viewer";
  const docText = contract ? contract.documents.map((d) => d.text).join("\\n\\n") : "";

  show(\`<p><a href="#/">← Customers</a></p><h1>\${esc(name)}</h1>
  <p class="sub">\${confirmed ? \`Checking invoices against confirmed terms v\${confirmed.version}, confirmed by \${esc(confirmed.confirmedBy)}.\` : "No confirmed terms yet, so invoices can't be checked."}</p>
  <div class="grid">
    <div class="panel"><h2 style="margin-top:0">Signed contract</h2><div class="doc">\${contract ? highlight(docText, check?.quotes ?? []) : "No contract on file."}</div></div>
    <div>
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">Terms \${latest ? \`v\${latest.version} <span class="pill \${latest.status}">\${latest.status}</span>\` : ""}</h2>
      <div class="row">\${contract && canAct ? \`<button id="read">Read with Claude</button><button id="demo">Load demo draft</button>\` : ""}</div></div>
      <div style="margin-top:12px">\${latest ? termsTable(latest, check) : '<p class="note">Draft the terms from the contract to begin.</p>'}</div>
      \${check?.problems?.length ? \`<div class="err">\${check.problems.map(esc).join("<br>")}</div>\` : ""}
      \${latest?.status === "draft" && canAct ? \`<div class="row" style="margin-top:12px">\${check?.problems?.length ? '<label><input type="checkbox" id="ack"> I have checked these problems</label>' : ""}<button class="primary" id="confirm">Confirm these terms</button></div>
        <p class="note">Confirming means you've compared every term with the highlighted contract text. Your name is recorded.</p>\` : ""}
    </div>
  </div>
  <h2>Invoice review</h2>
  <div class="row">\${confirmed && canAct ? '<label>As of <input type="date" id="asof"></label><button class="primary" id="run">Check all invoices</button>' : ""}</div>
  <div id="result"></div>
  \${runs.length ? \`<h2>Earlier reviews</h2><table><tr><th>When</th><th>As of</th><th>Terms</th><th>Policy</th><th>By</th><th class="num">Under-billed</th><th class="num">Over-billed</th></tr>\${runs.map((r) => \`<tr><td><a href="#" data-run="\${esc(r.id)}">\${esc(r.created_at.slice(0, 16).replace("T", " "))}</a></td><td>\${esc(r.as_of)}</td><td>v\${esc(r.terms_version ?? "-")}</td><td><code>\${esc(r.policy_version)}</code></td><td>\${esc(r.run_by)}</td><td class="num">\${money(r.leak_cents)}</td><td class="num">\${money(r.overbill_cents)}</td></tr>\`).join("")}</table>\` : ""}\`);

  const asof = $("#asof"); if (asof) asof.value = "2026-11-20";
  const draft = async (mode) => { try { await api(\`/customers/\${id}/draft\`, { method: "POST", body: { contractId: contract.contractId, mode } }); customer(id); } catch (e) { fail(e); } };
  $("#read")?.addEventListener("click", (ev) => { ev.target.disabled = true; ev.target.textContent = "Reading…"; draft("read"); });
  $("#demo")?.addEventListener("click", () => draft("demo"));
  $("#confirm")?.addEventListener("click", async () => {
    try { await api(\`/terms/\${latest.contractId}/\${latest.version}/confirm\`, { method: "POST", body: { acknowledgeProblems: $("#ack")?.checked ?? false } }); customer(id); } catch (e) { fail(e); }
  });
  $("#run")?.addEventListener("click", async () => {
    try { const r = await api(\`/customers/\${id}/review\`, { method: "POST", body: { asOf: $("#asof").value } }); renderResult(r.result, r.runId, []); } catch (e) { fail(e); }
  });
  document.querySelectorAll("[data-run]").forEach((a) => a.addEventListener("click", async (ev) => { ev.preventDefault(); const run = await api("/runs/" + a.dataset.run); renderResult(run.result, run.id, run.investigations); }));
}

const VERDICT = { supported: "stands", explained: "explained", escalate: "needs a person" };
function investigationsHtml(list) {
  if (!list.length) return "";
  return \`<h2>Investigations</h2><table><tr><th>Exception</th><th>What the records show</th><th class="num">Amount</th></tr>\${list.map((i) => \`<tr>
    <td><span class="pill \${i.final.verdict}">\${VERDICT[i.final.verdict]}</span><br><code>\${esc(i.exception.code)}</code></td>
    <td>\${esc(i.final.explanation)}
      \${i.final.evidence.map((e) => \`<div class="quote">\${esc(e.quote)} <span class="note">(\${esc(e.source)} \${esc(e.ref)})</span></div>\`).join("")}
      \${i.final.verdict === "escalate" ? \`<ul class="workings">\${i.final.questions.map((q) => "<li>" + esc(q) + "</li>").join("")}</ul>\` : ""}
      \${i.overruled ? \`<p class="note">The checks changed the agent's verdict (\${esc(i.proposed?.verdict ?? "none")}): \${esc(i.overruled)}</p>\` : ""}</td>
    <td class="num">\${money(i.exception.totalCents)}</td></tr>\`).join("")}</table>
  <p class="note">Only exceptions that stand are drafted as corrections. Amounts come from the rules, never from the agent.</p>\`;
}

function renderResult(r, runId, investigations) {
  const f = r.findings;
  const exceptions = f.some((x) => x.kind !== "review" && x.amountCents > 0);
  const canInvestigate = runId && exceptions && !investigations.length && me.role !== "viewer";
  $("#result").innerHTML = \`<div class="kpi" style="margin-top:12px"><div><span>Under-billed</span><b>\${money(r.leakCents)}</b></div><div><span>Over-billed</span><b>\${money(r.overbillCents)}</b></div><div><span>Invoices checked</span><b>\${r.reviewedInvoiceIds.length}</b></div><div><span>Corrections drafted</span><b>\${r.corrections.length}</b></div></div>
  \${f.length ? \`<table><tr><th>Finding</th><th>Detail and evidence</th><th class="num">Amount</th></tr>\${f.map((x) => \`<tr><td><span class="pill \${x.kind}">\${x.kind === "leak" ? "under-billed" : x.kind === "overbill" ? "over-billed" : "review"}</span><br><code>\${esc(x.code)}</code></td>
    <td>\${esc(x.message)}\${x.sources.map((s) => \`<div class="quote">\${esc(s.quote)}\${s.clause ? " (" + esc(s.clause) + ")" : ""}</div>\`).join("")}\${x.workings ? \`<ul class="workings">\${x.workings.map((w) => "<li>" + esc(w) + "</li>").join("")}</ul>\` : ""}</td>
    <td class="num">\${x.amountCents ? money(x.amountCents) : ""}</td></tr>\`).join("")}</table>\` : '<p class="panel">Every invoice matches the contract.</p>'}
  \${r.corrections.length ? '<p class="note">Drafted corrections are waiting in <a href="#/queue">Approvals</a>. Nothing is sent until an approver signs off.</p>' : ""}
  \${canInvestigate ? '<div class="row" style="margin-top:12px"><button id="investigate">Investigate exceptions</button><span class="note">Claude checks CRM notes, side letters, credits already issued and usage, then backs each exception with evidence, explains it, or asks a person.</span></div>' : ""}
  <div id="investigations">\${investigationsHtml(investigations ?? [])}</div>\`;
  $("#investigate")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true; ev.target.textContent = "Investigating…";
    try { const out = await api(\`/runs/\${runId}/investigate\`, { method: "POST" }); ev.target.parentElement.remove(); $("#investigations").innerHTML = investigationsHtml(out.investigations); }
    catch (e) { ev.target.disabled = false; ev.target.textContent = "Investigate exceptions"; fail(e); }
  });
}

async function queue() {
  const list = await api("/corrections");
  show(\`<h1>Approvals</h1><p class="sub">Corrections are routed by amount. You're signed in as \${esc(ROLE[me.role])}.</p>
  \${list.length ? \`<table><tr><th>Correction</th><th>Customer</th><th>Needs</th><th>Status</th><th class="num">Amount</th><th></th></tr>\${list.map((c) => \`<tr>
    <td>\${c.draft.type === "credit_memo" ? "Credit memo" : "Supplemental invoice"}<br><span class="note">\${c.draft.lines.length} line(s), terms v\${c.draft.termsVersion}, policy <code>\${esc(c.draft.policyVersion)}</code></span>
      <details><summary class="note">Lines</summary><ul class="workings">\${c.draft.lines.map((l) => \`<li>\${money(l.amountCents)}: \${esc(l.description)}</li>\`).join("")}</ul></details></td>
    <td><a href="#/c/\${esc(c.draft.customerId)}">\${esc(c.draft.customerId)}</a></td><td>\${esc(ROLE[c.draft.approverRole])}</td>
    <td><span class="pill \${c.status}">\${c.status}</span>\${c.decidedBy ? \`<br><span class="note">\${esc(c.decidedBy)}\${c.decisionNote ? ": " + esc(c.decisionNote) : ""}</span>\` : ""}\${c.postedRef ? \`<br><code>\${esc(c.postedRef)}</code>\` : ""}\${c.staleReason ? \`<br><span class="note">\${esc(c.staleReason)}</span>\` : ""}</td>
    <td class="num">\${money(c.draft.totalCents)}</td>
    <td>\${c.status === "pending" && me.role !== "viewer" ? \`<div class="row"><button class="primary" data-a="approve" data-id="\${c.id}">Approve</button><button data-a="reject" data-id="\${c.id}">Reject</button></div>\` : c.status === "approved" && me.role !== "viewer" ? \`<button data-a="post" data-id="\${c.id}">Create draft in billing</button>\` : ""}</td></tr>\`).join("")}</table>\` : '<p class="panel">Nothing waiting.</p>'}\`);
  document.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", async () => {
    try {
      if (b.dataset.a === "post") await api(\`/corrections/\${b.dataset.id}/post\`, { method: "POST" });
      else {
        const note = b.dataset.a === "reject" ? prompt("Why are you rejecting this?") : "";
        if (b.dataset.a === "reject" && !note) return;
        await api(\`/corrections/\${b.dataset.id}/decision\`, { method: "POST", body: { decision: b.dataset.a, note } });
      }
      queue();
    } catch (e) { fail(e); }
  }));
}

async function settings() {
  const q = await api("/quickbooks/status");
  const canConnect = me.role === "controller" || me.role === "cfo";
  show(\`<h1>Connections</h1><p class="sub">Where invoices come from, and where approved corrections go.</p>
  <div class="panel"><h2 style="margin-top:0">QuickBooks Online</h2>
  <p>\${q.connected ? \`<span class="pill ok">connected</span> Company \${esc(q.realmId)} (\${esc(q.environment)}), connected by \${esc(q.connectedBy)} on \${esc(q.connectedAt.slice(0, 10))}.\` : '<span class="pill draft">not connected</span>'}</p>
  <p class="note">\${q.active ? "This app reads invoices from QuickBooks." : "This app is using demo data. Set BILLING_SOURCE to quickbooks to read from QuickBooks once connected."}
  Fine Print reads customers, items, invoices, credit memos and payments. It writes only corrections a person has approved, and never emails them.</p>
  \${!q.configured ? '<p class="note">Not set up: the QuickBooks app keys and token key are missing.</p>' : canConnect ? \`<button class="primary" id="qbo">\${q.connected ? "Reconnect" : "Connect"} QuickBooks</button>\` : '<p class="note">A controller or CFO connects QuickBooks.</p>'}
  </div>\`);
  $("#qbo")?.addEventListener("click", async () => { try { const { url } = await api("/quickbooks/connect", { method: "POST" }); location.href = url; } catch (e) { fail(e); } });
}

async function audit() {
  const [events, v] = await Promise.all([api("/audit"), api("/audit/verify")]);
  show(\`<h1>Audit log</h1><p class="sub">Append-only. Each entry is chained to the one before it, so any edit to history shows up.</p>
  <p><span class="pill \${v.ok ? "ok" : "leak"}">\${v.ok ? \`Chain intact: \${v.events} entries verified\` : \`Chain broken at entry \${v.brokenAt}\`}</span></p>
  <table><tr><th>#</th><th>When</th><th>Who</th><th>What</th><th>Subject</th><th>Detail</th></tr>\${events.map((e) => \`<tr><td>\${e.seq}</td><td>\${esc(e.at.slice(0, 19).replace("T", " "))}</td><td>\${esc(e.actor)}</td><td><code>\${esc(e.action)}</code></td><td><code>\${esc(e.subject)}</code></td><td><code>\${esc(e.detail_json)}</code></td></tr>\`).join("")}</table>\`);
}

async function route() {
  const h = location.hash || "#/";
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", (h === "#/" || h.startsWith("#/c/")) ? a.dataset.nav === "customers" : h.startsWith("#/" + a.dataset.nav)));
  try {
    if (!me) { me = await api("/me"); $("#who").textContent = \`\${me.email} · \${ROLE[me.role]} · policy \${me.policyVersion} · \${me.source} data\`; }
    if (h.startsWith("#/c/")) await customer(decodeURIComponent(h.slice(4)));
    else if (h === "#/queue") await queue();
    else if (h === "#/audit") await audit();
    else if (h === "#/settings") await settings();
    else await customers();
  } catch (e) { show(""); fail(e); }
}
addEventListener("hashchange", route);
route();
</script>
</body>
</html>`;
