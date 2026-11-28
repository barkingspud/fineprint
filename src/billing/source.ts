import type { CorrectionDraft, Customer, IssuedInvoice } from "../domain/types";
import type { CatalogItem, ContractDocument } from "../extract/extract";
import type { CustomerContext } from "../investigate/types";

/**
 * The only way Fine Print touches a billing system (QuickBooks Online, or the demo data).
 *
 * Reads are free to call. `createCorrection` is called only for a correction a
 * person has approved (see store/workflow.ts). It records the invoice or credit
 * memo in the billing system but never emails it: sending stays a human action there.
 */
export interface BillingSource {
  readonly name: string;
  listCustomers(): Promise<Customer[]>;
  listInvoices(customerId: string, since?: string): Promise<IssuedInvoice[]>;
  listCatalog(): Promise<CatalogItem[]>;
  createCorrection(draft: CorrectionDraft, ref: { correctionId: string; approvedBy: string }): Promise<{ externalId: string }>;
  /**
   * How much of a posted correction has been settled: paid by the customer for a
   * supplemental invoice, or applied for a credit memo. Read-only.
   */
  settledCents(externalId: string, type: CorrectionDraft["type"]): Promise<number>;
}

/** Where signed contracts come from (a CRM such as HubSpot, a file store, or the demo set). */
export interface ContractSource {
  readonly name: string;
  listContracts(customerId: string): Promise<{ contractId: string; documents: ContractDocument[] }[]>;
}

/**
 * What an investigation may read beyond the contract and invoices: CRM notes and
 * side letters (e.g. HubSpot), credit memos and adjustments already in billing, usage.
 */
export interface ContextSource {
  readonly name: string;
  customerContext(customerId: string): Promise<CustomerContext>;
}
