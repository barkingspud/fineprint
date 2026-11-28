/**
 * Renders each golden scenario's confirmed terms into a plausible contract
 * document, so the contract-reading step can be scored against known answers.
 *
 * The documents include clauses that look like billing terms but aren't
 * (late-payment interest, a service-credit cap, a rate "available on request")
 * to check the model doesn't turn them into terms.
 */
import type { CatalogItem, ContractDocument } from "../src/extract/extract";
import type { ContractTerms } from "../src/domain/types";
import { pickConfirmedTerms } from "../src/engine/review";
import type { Scenario } from "./scenarios";

const VENDOR = "Brightwater Business Services, LLC";

function longDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

function termClause(t: ContractTerms): string {
  if (!t.endDate) return "This Agreement continues until terminated by either party on ninety (90) days' written notice.";
  const base = `The initial term begins on the Effective Date and ends on ${longDate(t.endDate)}.`;
  return t.autoRenews
    ? `${base} It renews automatically for successive one-year terms unless either party gives sixty (60) days' notice of non-renewal.`
    : `${base} It does not renew automatically.`;
}

function render(t: ContractTerms, docQuotes: { clause?: string; quote: string }[]): string {
  const schedule = docQuotes.map((q) => `${q.clause ?? "Pricing"}. ${q.quote}`).join("\n\n");
  return `MASTER SERVICES AGREEMENT

This Master Services Agreement (the "Agreement") is entered into as of ${longDate(t.effectiveDate)} (the "Effective Date") between ${VENDOR} ("Provider") and ${t.customerName} ("Customer").

1. Services. Provider will deliver the services described in the Order Form and Schedules attached to this Agreement.

2. Term. ${termClause(t)}

3. Invoicing. Provider will invoice Customer ${t.billingFrequency === "monthly" ? "monthly in advance" : "quarterly in advance"}. Invoices are due within thirty (30) days.

4. Late Payment. Overdue amounts accrue interest at one and one-half percent (1.5%) per month or the maximum rate permitted by law, whichever is less.

5. Service Credits. If availability falls below 99.5% in a month, Customer may request a service credit of up to 10% of that month's fees. Service credits are Customer's sole remedy for unavailability.

6. Additional Services. Professional services outside the scope of the Order Form are available at Provider's then-current rates, quoted on request.

7. Confidentiality. Each party will protect the other's Confidential Information with at least reasonable care.

8. Limitation of Liability. Neither party's aggregate liability will exceed the fees paid in the twelve (12) months preceding the claim.

SCHEDULE A: FEES

${schedule}

IN WITNESS WHEREOF, the parties have executed this Agreement as of the Effective Date.`;
}

function quotesOf(t: ContractTerms) {
  return [...t.items.map((i) => i.source), ...t.escalators.map((e) => e.source), ...t.discounts.map((d) => d.source), ...t.minimums.map((m) => m.source)];
}

export interface ContractCase {
  scenarioId: string;
  expected: ContractTerms;
  documents: ContractDocument[];
  catalog: CatalogItem[];
}

export function contractCases(scenarios: Scenario[]): ContractCase[] {
  const out: ContractCase[] = [];
  for (const sc of scenarios) {
    const confirmed = pickConfirmedTerms(sc.terms);
    if (!confirmed) continue; // s18 has no confirmed terms to compare against
    const superseded = sc.terms.find((t) => t.status === "superseded");

    let documents: ContractDocument[];
    if (superseded) {
      // Master agreement with the original price, plus an amendment that changes it.
      const master = render(superseded, quotesOf(superseded));
      const amendment = `AMENDMENT NO. 1 TO MASTER SERVICES AGREEMENT

This Amendment No. 1 is made between ${VENDOR} and ${confirmed.customerName} and amends the Master Services Agreement dated ${longDate(confirmed.effectiveDate)}, with effect from that date.

1. Schedule A is amended as follows. ${confirmed.items.map((i) => i.source.quote).join(" ")}

2. All other terms of the Agreement remain in full force and effect.`;
      documents = [
        { id: "msa", title: "Master Services Agreement", text: master },
        { id: "amendment-1", title: "Amendment No. 1", text: amendment },
      ];
    } else {
      documents = [{ id: "msa", title: "Master Services Agreement", text: render(confirmed, quotesOf(confirmed)) }];
    }

    const catalog: CatalogItem[] = [
      ...confirmed.items.map((i) => ({ code: i.itemCode, description: i.description })),
      { code: "MIN-TRUEUP", description: "Minimum commitment true-up" },
      { code: "PRO-SVCS", description: "Professional services, per hour" },
      { code: "ONBOARD", description: "One-time onboarding fee" },
    ];
    out.push({ scenarioId: sc.id, expected: confirmed, documents, catalog });
  }
  return out;
}
