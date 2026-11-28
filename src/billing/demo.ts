import type { CorrectionDraft, Customer, IssuedInvoice } from "../domain/types";
import type { CatalogItem } from "../extract/extract";
import { contractCases } from "../../evals/contracts";
import { SCENARIOS } from "../../evals/scenarios";
import type { BillingSource, ContractSource } from "./source";

/** The golden set's fictional customers, served as if from a billing system and a contract store. */
export class DemoBillingSource implements BillingSource, ContractSource {
  readonly name = "demo";
  private created: { draft: CorrectionDraft; externalId: string }[] = [];

  async listCustomers(): Promise<Customer[]> {
    return SCENARIOS.map((s) => ({ id: `cus-${s.id}`, name: s.customerName, aliases: [] }));
  }

  async listInvoices(customerId: string, since?: string): Promise<IssuedInvoice[]> {
    const sc = SCENARIOS.find((s) => `cus-${s.id}` === customerId);
    return (sc?.invoices ?? []).filter((i) => !since || i.invoiceDate >= since);
  }

  async listCatalog(): Promise<CatalogItem[]> {
    const seen = new Map<string, string>();
    for (const s of SCENARIOS) for (const t of s.terms) for (const i of t.items) seen.set(i.itemCode, i.description);
    seen.set("MIN-TRUEUP", "Minimum commitment true-up");
    return [...seen].map(([code, description]) => ({ code, description }));
  }

  async listContracts(customerId: string) {
    return contractCases(SCENARIOS)
      .filter((c) => c.expected.customerId === customerId)
      .map((c) => ({ contractId: c.expected.contractId, documents: c.documents }));
  }

  /** Demo data has no payments, so nothing is ever reported as collected. */
  async settledCents(): Promise<number> {
    return 0;
  }

  async createCorrection(draft: CorrectionDraft, ref: { correctionId: string }) {
    const externalId = `DEMO-${draft.type === "credit_memo" ? "CM" : "INV"}-${ref.correctionId.slice(-6).toUpperCase()}`;
    this.created.push({ draft, externalId });
    return { externalId };
  }
}
