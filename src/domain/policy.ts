import { parse } from "yaml";
import { z } from "zod";

const Role = z.enum(["billing_specialist", "controller", "cfo"]);

export const PolicySchema = z.object({
  version: z.string().min(1),
  currency: z.string().length(3),
  pricing: z.object({
    unit_price_tolerance_cents: z.number().int().min(0),
    escalator_rounding: z.literal("per_step_half_up"),
  }),
  corrections: z.object({
    min_supplemental_cents: z.number().int().min(0),
    min_credit_cents: z.number().int().min(0),
    backbill_lookback_months: z.number().int().min(0),
  }),
  coverage: z.object({
    missing_invoice_grace_days: z.number().int().min(0),
  }),
  controls: z.object({
    segregation_of_duties: z.boolean(),
  }),
  approval_bands: z
    .array(z.object({ role: Role, max_cents: z.number().int().positive().optional() }))
    .min(1)
    .refine((bands) => bands[bands.length - 1]!.max_cents === undefined, {
      message: "The last approval band must have no max_cents (it catches everything larger).",
    }),
});

export type Policy = z.infer<typeof PolicySchema>;

/** Parse and validate the policy YAML. Throws on any invalid or missing field. */
export function parsePolicy(yamlText: string): Policy {
  return PolicySchema.parse(parse(yamlText));
}
