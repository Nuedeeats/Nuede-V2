import { z } from "zod";

import { allergenListSchema, mealPlanSelectionStorageSchema } from "./mealPlans.js";

// Meal Plan v2 (Cycle 9): the public quote request. The browser names plans
// and the customer's selected allergens only; the server loads the plans'
// meals, prices, costs and pricing rules itself and returns a customer-safe
// quote. Nothing is persisted.

export const MEAL_PLAN_QUOTE_MAX_PLANS = 10;

// Eight lowercase hex characters (FNV-1a 32-bit, see
// packages/domain/src/mealPlanPricing.js). Change detection only, never a
// security token: the server always recomputes the quote.
export const MEAL_PLAN_QUOTE_SIGNATURE_PATTERN = /^[0-9a-f]{8}$/;

export const mealPlanQuoteSignatureSchema = z.string()
  .regex(MEAL_PLAN_QUOTE_SIGNATURE_PATTERN, "Refresh the meal plan to see its current meals and price.");

export const mealPlanQuoteRequestSchema = z.object({
  mealPlanIds: z.array(z.string().uuid("Choose a valid meal plan."))
    .min(1, "Choose at least one meal plan.")
    .max(MEAL_PLAN_QUOTE_MAX_PLANS, `Quote at most ${MEAL_PLAN_QUOTE_MAX_PLANS} meal plans at once.`),
  allergies: allergenListSchema,
}).strict();

// Meal Plan v2 (Cycle 10): version 2 of the storefront's saved meal-plan
// selection (browser storage only, see mealPlanSelectionStorageSchema in
// mealPlans.js for version 1). `quoteSignature` is the signature of the
// server quote the customer last confirmed for this plan and these
// allergies, or null when they have not seen one yet (for example after a
// version 1 selection is migrated). It is sent with checkout so the server
// can tell whether the meals or price changed.
export const mealPlanSelectionStorageV2Schema = mealPlanSelectionStorageSchema.extend({
  version: z.literal(2),
  quoteSignature: mealPlanQuoteSignatureSchema.nullable(),
}).strict();
