// Core domain types. All money is integer cents; all dates are ISO yyyy-mm-dd.

export type Cents = number;
export type IsoDate = string;

/** Where in the signed contract a term came from. Every term carries one. */
export interface SourceQuote {
  /** Exact text from the contract that supports the term. */
  quote: string;
  /** Clause or section label, e.g. "4.2" or "Schedule A". */
  clause?: string;
  /** Which document: the master agreement or an amendment. */
  documentId?: string;
}

export interface PriceTier {
  /** The tier applies when the line quantity is at least this. */
  fromQty: number;
  unitPriceCents: Cents;
}

export interface PricedItem {
  /** Item or service code as it appears in the billing system. */
  itemCode: string;
  description: string;
  unit: string;
  /** Base unit price at the contract's effective date. */
  unitPriceCents: Cents;
  /** Volume tiers (all-units). If present they replace unitPriceCents by quantity. */
  tiers?: PriceTier[];
  source: SourceQuote;
}

export interface Escalator {
  type: "fixed_pct";
  /** Annual increase in percent, e.g. 3 for 3%. */
  pct: number;
  /** First date the increase applies. Repeats every 12 months after that. */
  firstIncreaseDate: IsoDate;
  /** Item codes it applies to. Empty means all priced items. */
  appliesTo: string[];
  source: SourceQuote;
}

export interface Discount {
  description: string;
  /** Percent off the unit price, e.g. 10 for 10%. */
  pct: number;
  startDate: IsoDate;
  /** Last day the discount applies. After this, full price is owed. */
  endDate: IsoDate;
  appliesTo: string[];
  source: SourceQuote;
}

export interface MinimumCommitment {
  /** Minimum billed per period for the covered items, before tax. */
  amountCents: Cents;
  period: "month" | "quarter";
  appliesTo: string[];
  /** Item code used for the shortfall true-up line. */
  trueUpItemCode: string;
  source: SourceQuote;
}

export type TermsStatus = "draft" | "confirmed" | "superseded";

/**
 * The billing terms of one customer contract, including amendments.
 *
 * Terms are drafted by the model from the signed documents and are never used
 * to check invoices until a person has confirmed them (status "confirmed").
 */
export interface ContractTerms {
  contractId: string;
  /** Version of these terms. Each amendment or correction creates a new one. */
  version: number;
  status: TermsStatus;
  customerId: string;
  customerName: string;
  effectiveDate: IsoDate;
  /** Last day of the term. Absent means evergreen. */
  endDate?: IsoDate;
  autoRenews: boolean;
  billingFrequency: "monthly" | "quarterly";
  items: PricedItem[];
  escalators: Escalator[];
  discounts: Discount[];
  minimums: MinimumCommitment[];
  confirmedBy?: string;
  confirmedAt?: string;
}

export interface Customer {
  id: string;
  name: string;
  aliases: string[];
}

export interface InvoiceLine {
  itemCode?: string;
  description: string;
  qty: number;
  unitPriceCents: Cents;
  amountCents: Cents;
}

/** An invoice already issued from the billing system. */
export interface IssuedInvoice {
  id: string;
  docNumber: string;
  customerId: string;
  invoiceDate: IsoDate;
  /** Service period the invoice covers, if the billing system records it. */
  periodStart?: IsoDate;
  periodEnd?: IsoDate;
  lines: InvoiceLine[];
  /** Invoice-level discount, as a positive number of cents. */
  discountCents: Cents;
  totalCents: Cents;
}

export type FindingCode =
  | "ESCALATOR_NOT_APPLIED"
  | "EXPIRED_DISCOUNT_APPLIED"
  | "EXPIRED_DISCOUNT_AND_ESCALATOR"
  | "WRONG_TIER"
  | "UNDERBILLED"
  | "OVERBILLED"
  | "MINIMUM_SHORTFALL_NOT_BILLED"
  | "MISSING_INVOICE"
  | "ITEM_NOT_IN_CONTRACT"
  | "BILLED_AFTER_CONTRACT_END"
  | "NO_CONFIRMED_TERMS";

/**
 * leak:     we billed less than the contract says. Money we can recover.
 * overbill: we billed more than the contract says. Money we owe back.
 * review:   something a person should look at; no amount is claimed.
 */
export type FindingKind = "leak" | "overbill" | "review";

export interface Finding {
  code: FindingCode;
  kind: FindingKind;
  /** Amount recoverable (leak) or owed back (overbill), in cents. Zero for review. */
  amountCents: Cents;
  message: string;
  invoiceId?: string;
  invoiceLine?: number;
  itemCode?: string;
  period?: string;
  /** The contract text this finding relies on. */
  sources: SourceQuote[];
  /** How the expected figure was worked out, step by step, for the reviewer. */
  workings?: string[];
}

export type CorrectionType = "supplemental_invoice" | "credit_memo";

export interface CorrectionLine {
  itemCode: string;
  description: string;
  amountCents: Cents;
  findingIndex: number;
}

/** A correction the agent drafts. Nothing is sent to a customer without approval. */
export interface CorrectionDraft {
  type: CorrectionType;
  customerId: string;
  contractId: string;
  termsVersion: number;
  lines: CorrectionLine[];
  totalCents: Cents;
  approverRole: ApproverRole;
  policyVersion: string;
}

export type ApproverRole = "billing_specialist" | "controller" | "cfo";

export interface ReviewResult {
  customerId: string;
  contractId?: string;
  termsVersion?: number;
  policyVersion: string;
  reviewedInvoiceIds: string[];
  findings: Finding[];
  corrections: CorrectionDraft[];
  leakCents: Cents;
  overbillCents: Cents;
}
