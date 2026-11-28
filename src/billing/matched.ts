/**
 * Until a CRM is connected, the demo contracts and CRM notes stand in for the
 * customers in QuickBooks, matched by customer name. Credit memos come from
 * QuickBooks itself, so investigations see what's really in billing.
 *
 * Use with a QuickBooks sandbox loaded by `npm run qbo:seed`.
 */
import { contractCases } from "../../evals/contracts";
import { INVESTIGATIONS } from "../../evals/investigations";
import type { ContractTerms, Customer } from "../domain/types";
import { pickConfirmedTerms } from "../engine/review";
import { EMPTY_CONTEXT, type CustomerContext } from "../investigate/types";
import { DEMO_SCENARIOS } from "./demo";
import type { QboBillingSource } from "./qbo";
import type { ContextSource, ContractSource } from "./source";

const norm = (s: string) => s.trim().toLowerCase();

export class NameMatchedDemoContracts implements ContractSource, ContextSource {
  readonly name = "demo-contracts-by-name";
  private customers?: Promise<Customer[]>;

  constructor(private qbo: QboBillingSource) {}

  private async scenarioFor(customerId: string) {
    const c = (await (this.customers ??= this.qbo.listCustomers())).find((x) => x.id === customerId);
    if (!c) return undefined;
    const names = [c.name, ...c.aliases].map(norm);
    return DEMO_SCENARIOS.find((s) => names.includes(norm(s.customerName)));
  }

  async listContracts(customerId: string) {
    const sc = await this.scenarioFor(customerId);
    if (!sc) return [];
    return contractCases([sc]).map((c) => ({ contractId: c.expected.contractId, documents: c.documents }));
  }

  /** The golden terms for a matched customer, re-keyed to the QuickBooks customer id. */
  async demoTerms(customerId: string, contractId: string): Promise<ContractTerms | undefined> {
    const t = pickConfirmedTerms((await this.scenarioFor(customerId))?.terms ?? []);
    return t && t.contractId === contractId ? { ...structuredClone(t), customerId } : undefined;
  }

  async customerContext(customerId: string): Promise<CustomerContext> {
    const sc = await this.scenarioFor(customerId);
    const demo = INVESTIGATIONS.find((c) => c.id === sc?.id)?.context ?? EMPTY_CONTEXT;
    return { crm: demo.crm, usage: demo.usage, billingRecords: await this.qbo.billingRecords(customerId) };
  }
}
