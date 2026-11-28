import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { parsePolicy } from "../src/domain/policy";
import { verifyAuditChain } from "../src/store/audit";
import { assertPostable, confirmTerms, decideCorrection, getCorrection, markPosted, runReview, saveDraftTerms, type Actor } from "../src/store/workflow";
import { AS_OF, SCENARIOS } from "../evals/scenarios";
import { makeD1 } from "./d1-shim";

const policy = parsePolicy(readFileSync("policy/review-policy.yaml", "utf8"));
const bluebird = SCENARIOS.find((s) => s.id === "s02")!; // $1,152 missed increase -> controller
const specialist: Actor = { email: "sam@example.com", role: "billing_specialist" };
const controller: Actor = { email: "casey@example.com", role: "controller" };
const okCheck = { quotes: [{ path: "items[0]", quote: "x", found: true }], problems: [] };

let db: D1Database;
beforeEach(() => {
  db = makeD1();
});

async function confirmedBluebird(by: Actor = specialist) {
  const draft = await saveDraftTerms(db, bluebird.terms[0]!, { draftedBy: "claude-opus-5-5", check: okCheck, actor: by });
  await confirmTerms(db, draft.contractId, draft.version, by);
}

describe("terms", () => {
  it("won't confirm a draft whose quotes aren't in the contract", async () => {
    const bad = { quotes: [{ path: "escalators[0]", quote: "made up", found: false }], problems: ["escalators[0]: not found"] };
    const d = await saveDraftTerms(db, bluebird.terms[0]!, { draftedBy: "claude-opus-5-5", check: bad, actor: specialist });
    await expect(confirmTerms(db, d.contractId, d.version, specialist, { acknowledgeProblems: true })).rejects.toThrow(/isn't in the contract/);
  });

  it("needs open problems acknowledged", async () => {
    const check = { ...okCheck, problems: ["1 term(s) need a person's decision"] };
    const d = await saveDraftTerms(db, bluebird.terms[0]!, { draftedBy: "claude-opus-5-5", check, actor: specialist });
    await expect(confirmTerms(db, d.contractId, d.version, specialist)).rejects.toThrow(/acknowledged/);
    await expect(confirmTerms(db, d.contractId, d.version, specialist, { acknowledgeProblems: true })).resolves.toBeTruthy();
  });

  it("supersedes the previous confirmed version", async () => {
    await confirmedBluebird();
    const d2 = await saveDraftTerms(db, bluebird.terms[0]!, { draftedBy: specialist.email, check: okCheck, actor: specialist });
    await confirmTerms(db, d2.contractId, d2.version, specialist);
    const { results } = await db.prepare("SELECT version, status FROM contract_terms ORDER BY version").all<{ version: number; status: string }>();
    expect(results).toEqual([{ version: 1, status: "superseded" }, { version: 2, status: "confirmed" }]);
  });
});

describe("corrections", () => {
  it("routes by size, enforces authority and segregation of duties, and only posts approved ones", async () => {
    await confirmedBluebird(specialist);
    const { correctionIds, result } = await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    expect(result.leakCents).toBe(115200);
    expect(correctionIds).toHaveLength(1);
    const id = correctionIds[0]!;

    await expect(markPosted(db, id, "QBO-1", controller, policy)).rejects.toThrow(/Only approved/);
    await expect(decideCorrection(db, id, "approve", specialist, policy)).rejects.toThrow(/controller role/);
    await expect(decideCorrection(db, id, "reject", controller, policy)).rejects.toThrow(/reason/);

    const approved = await decideCorrection(db, id, "approve", controller, policy, "Checked against the order form");
    expect(approved.status).toBe("approved");
    await expect(decideCorrection(db, id, "approve", controller, policy)).rejects.toThrow(/already approved/);
    expect((await markPosted(db, id, "QBO-1", controller, policy)).status).toBe("posted");
  });

  it("stops the person who confirmed the terms from approving", async () => {
    await confirmedBluebird(controller);
    const { correctionIds } = await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    await expect(decideCorrection(db, correctionIds[0]!, "approve", controller, policy)).rejects.toThrow(/someone else/);
  });
});

describe("stale approvals", () => {
  async function pendingCorrection() {
    await confirmedBluebird(specialist);
    const { correctionIds } = await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    return correctionIds[0]!;
  }
  async function confirmNewVersion() {
    const d = await saveDraftTerms(db, bluebird.terms[0]!, { draftedBy: specialist.email, check: okCheck, actor: specialist });
    await confirmTerms(db, d.contractId, d.version, specialist);
  }

  it("marks pending corrections stale when the terms are re-confirmed", async () => {
    const id = await pendingCorrection();
    await confirmNewVersion();
    const c = await getCorrection(db, id);
    expect(c!.status).toBe("stale");
    expect(c!.staleReason).toMatch(/changed to v2/);
    await expect(decideCorrection(db, id, "approve", controller, policy)).rejects.toThrow(/already stale/);
  });

  it("won't post an approval given before the terms changed", async () => {
    const id = await pendingCorrection();
    await decideCorrection(db, id, "approve", controller, policy, "ok");
    await confirmNewVersion();
    expect((await getCorrection(db, id))!.status).toBe("stale");
    await expect(markPosted(db, id, "QBO-1", controller, policy)).rejects.toThrow(/approved corrections/);
  });

  it("refuses to approve or post under a different policy version, and records why", async () => {
    const id = await pendingCorrection();
    const newer = { ...policy, version: "2026.12.01-1" };
    await expect(decideCorrection(db, id, "approve", controller, newer)).rejects.toThrow(/out of date: Drafted under policy/);
    expect((await getCorrection(db, id))!.status).toBe("stale");

    const id2 = (await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist })).correctionIds[0]!;
    await decideCorrection(db, id2, "approve", controller, policy, "ok");
    await expect(assertPostable(db, id2, newer, controller)).rejects.toThrow(/out of date/);
    const { results } = await db.prepare("SELECT subject FROM audit_events WHERE action = 'correction.stale'").all<{ subject: string }>();
    expect(results.map((r) => r.subject)).toEqual([id, id2]);
    expect(await verifyAuditChain(db)).toMatchObject({ ok: true });
  });

  it("leaves corrections drafted from the new terms alone", async () => {
    await confirmedBluebird(specialist);
    await confirmNewVersion();
    const { correctionIds } = await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    const ok = await decideCorrection(db, correctionIds[0]!, "approve", controller, policy, "ok");
    expect(ok.status).toBe("approved");
  });
});

describe("audit log", () => {
  it("chains every step and detects tampering", async () => {
    await confirmedBluebird();
    await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    const ok = await verifyAuditChain(db);
    expect(ok).toEqual({ ok: true, events: 3 });

    await expect(db.prepare("UPDATE audit_events SET actor = 'mallory' WHERE seq = 1").run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM audit_events").run()).rejects.toThrow(/append-only/);

    // Someone with raw database access drops the trigger and edits history: the chain shows it.
    const raw = (db as unknown as { _raw: import("node:sqlite").DatabaseSync })._raw;
    raw.exec("DROP TRIGGER audit_no_update; UPDATE audit_events SET actor = 'mallory' WHERE seq = 2;");
    expect(await verifyAuditChain(db)).toEqual({ ok: false, events: 3, brokenAt: 2 });
  });
});

describe("money ledger", () => {
  it("keeps found, approved, posted and collected apart", async () => {
    const { ledger, syncCollections } = await import("../src/store/ledger");
    await confirmedBluebird(specialist);
    const { correctionIds } = await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    // A second review of the same customer must not double-count what was found.
    await runReview(db, { customerId: "cus-s02", invoices: bluebird.invoices, policy, asOf: AS_OF, actor: specialist });
    let l = await ledger(db);
    expect(l.underbilled).toEqual({ foundCents: 115200, approvedCents: 0, postedCents: 0, collectedCents: 0 });
    expect(l.pendingCents).toBe(230400);

    const id = correctionIds[0]!;
    await decideCorrection(db, id, "approve", controller, policy, "ok");
    await markPosted(db, id, "QBO-77", controller, policy);
    const paid = { name: "test", settledCents: async () => 50000 } as unknown as import("../src/billing/source").BillingSource;
    expect(await syncCollections(db, paid, controller)).toEqual({ checked: 1, changed: 1 });
    l = await ledger(db);
    expect(l.underbilled).toEqual({ foundCents: 115200, approvedCents: 115200, postedCents: 115200, collectedCents: 50000 });
    expect(await verifyAuditChain(db)).toMatchObject({ ok: true });
  });
});
