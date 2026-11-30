import { supabase, supabaseConfigurationError } from "../../../lib/supabaseClient.js";
import { MealPlanQuoteError, requestMealPlanQuotes } from "../utils/mealPlanQuoteRequest.js";

// Meal Plan v2 (Cycle 10): asks the `quote-meal-plan` Edge Function for the
// customer-safe quote of each plan: swapped schedule, unresolved slots,
// allergens after swaps and the price breakdown. Only plan IDs and selected
// allergen keys are sent; nothing is persisted. Like checkoutApi.js, it goes
// through the Supabase Functions client.

export { MealPlanQuoteError };

/** Returns the configured Supabase client or fails with the setup error. */
function requireSupabase() {
  if (!supabase) throw new MealPlanQuoteError(supabaseConfigurationError);
  return supabase;
}

/**
 * Quotes plans for the selected allergens and returns a `Map` of plan ID →
 * `{ status: "ok", quote }` or `{ status: "error", code }` for every
 * requested plan (see `requestMealPlanQuotes`).
 *
 * @param {{ mealPlanIds: string[], allergies: string[] }} input
 */
export function getMealPlanQuotes(input) {
  return requestMealPlanQuotes(input, (body) => requireSupabase().functions.invoke("quote-meal-plan", { body }));
}
