import type { CorrectionDraft, Customer, IssuedInvoice } from "../domain/types";
import type { CatalogItem, ContractDocument } from "../extract/extract";

/**
 * The only way Fine Print touches a billing system (QuickBooks Online, or the demo data).
 *
 * Reads are free to call. `createCorrection` is called only for a correction a
 * person has approved (see store/workflow.ts), and it creates a DRAFT in the
 * billing system, never a sent invoice: sending stays a human action there too.
 */
export interface BillingSource {
  readonly name: string;
  listCustomers(): Promise<Customer[]>;
  listInvoices(customerId: string, since?: string): Promise<IssuedInvoice[]>;
  listCatalog(): Promise<CatalogItem[]>;
  createCorrection(draft: CorrectionDraft, ref: { correctionId: string; approvedBy: string }): Promise<{ externalId: string }>;
}

/** Where signed contracts come from (a CRM such as HubSpot, a file store, or the demo set). */
export interface ContractSource {
  readonly name: string;
  listContracts(customerId: string): Promise<{ contractId: string; documents: ContractDocument[] }[]>;
}
