import { z } from "zod";

/**
 * What the model returns when it reads a contract.
 *
 * Money is in dollars here because that's how contracts state it; it is
 * converted to integer cents before anything else sees it. Every term must
 * carry the verbatim quote it came from.
 */
const Quote = z.object({
  quote: z.string().describe("The exact words from the contract that state this term, copied character for character."),
  clause: z.string().nullable().describe("Section, clause or schedule label, if the document has one."),
});

export const DraftTermsSchema = z.object({
  customerName: z.string().describe("The customer's legal name as written in the contract."),
  effectiveDate: z.string().describe("Effective date, yyyy-mm-dd."),
  endDate: z.string().nullable().describe("Last day of the initial term, yyyy-mm-dd, or null if evergreen."),
  autoRenews: z.boolean(),
  billingFrequency: z.enum(["monthly", "quarterly"]),
  items: z.array(
    Quote.extend({
      description: z.string(),
      proposedItemCode: z
        .string()
        .nullable()
        .describe("The matching code from the billing item catalog provided, or null if no item clearly matches."),
      unit: z.string(),
      unitPrice: z.number().describe("Base price per unit in dollars."),
      tiers: z
        .array(z.object({ fromQty: z.number(), unitPrice: z.number() }))
        .describe("Volume tiers that price ALL units at the tier reached. Empty if not tiered."),
    }),
  ),
  escalators: z.array(
    Quote.extend({
      pct: z.number().describe("Annual increase in percent, e.g. 3 for 3%."),
      firstIncreaseDate: z.string().describe("First date the increase applies, yyyy-mm-dd."),
      appliesToDescriptions: z.array(z.string()).describe("Descriptions of the items it applies to. Empty means all."),
    }),
  ),
  discounts: z.array(
    Quote.extend({
      description: z.string(),
      pct: z.number(),
      startDate: z.string(),
      endDate: z.string().describe("Last day the discount applies, yyyy-mm-dd."),
      appliesToDescriptions: z.array(z.string()),
    }),
  ),
  minimums: z.array(
    Quote.extend({
      amount: z.number().describe("Minimum per period in dollars."),
      period: z.enum(["month", "quarter"]),
      appliesToDescriptions: z.array(z.string()),
    }),
  ),
  unresolved: z
    .array(Quote.extend({ question: z.string().describe("What a person needs to decide or check.") }))
    .describe(
      "Billing terms you found but could not express in the fields above (for example CPI-linked increases, " +
        "credits, rebates or conditions), or terms that conflict. Never drop a billing term silently.",
    ),
});

export type DraftTerms = z.infer<typeof DraftTermsSchema>;
