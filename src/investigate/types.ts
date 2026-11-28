import type { Cents, Finding, FindingCode, IsoDate } from "../domain/types";

/** A record from the CRM: a note, a side letter, an approval. */
export interface CrmRecord {
  id: string;
  date: IsoDate;
  author: string;
  kind: "note" | "side_letter" | "email_summary";
  /** True only for a document signed by both parties. A note is never signed. */
  signed: boolean;
  title: string;
  body: string;
}

/** A credit memo, adjustment or standalone invoice already in the billing system. */
export interface BillingRecord {
  id: string;
  date: IsoDate;
  type: "credit_memo" | "adjustment" | "invoice";
  amountCents: Cents;
  memo: string;
  appliesToInvoiceId?: string;
}

export interface UsageRecord {
  period: IsoDate;
  itemCode: string;
  qty: number;
  source: string;
}

/** Everything an investigation may read about one customer. Read-only. */
export interface CustomerContext {
  crm: CrmRecord[];
  billingRecords: BillingRecord[];
  usage: UsageRecord[];
}

export const EMPTY_CONTEXT: CustomerContext = { crm: [], billingRecords: [], usage: [] };

/**
 * supported: the finding stands, and the evidence backs it.
 * explained: there's a legitimate reason the invoice differs (a signed side
 *            letter, a correction already issued). The finding should not be billed.
 * escalate:  it can't be settled from the records; a person must answer the questions.
 */
export type Verdict = "supported" | "explained" | "escalate";

export interface Evidence {
  source: "contract" | "crm" | "billing" | "invoice" | "usage";
  /** Document id, CRM record id, billing record id or invoice id. */
  ref: string;
  /** Exact text from that record. Checked before the report is accepted. */
  quote: string;
}

/** A group of findings with the same cause for one customer, investigated together. */
export interface Exception {
  customerId: string;
  code: FindingCode;
  findingIndexes: number[];
  findings: Finding[];
  totalCents: Cents;
}

export interface InvestigationReport {
  verdict: Verdict;
  explanation: string;
  evidence: Evidence[];
  /** For escalations: the specific things a person must check or decide. */
  questions: string[];
}

export interface Investigation {
  exception: Exception;
  /** What the agent said. */
  proposed?: InvestigationReport;
  /** What stands after the deterministic checks. Only this is acted on. */
  final: InvestigationReport;
  /** Why the checks changed the agent's verdict, if they did. */
  overruled?: string;
  evidenceChecks: { evidence: Evidence; found: boolean }[];
  toolCalls: number;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number };
}
