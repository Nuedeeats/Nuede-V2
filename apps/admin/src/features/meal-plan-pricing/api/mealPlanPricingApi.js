import { supabase, supabaseConfigurationError } from "../../../lib/supabaseClient.js";
import { MEAL_PLAN_PRICING_SELECT } from "../utils/mealPlanPricingUtils.js";

// The only module that reads or writes public.meal_plan_pricing_settings.
// RLS (Cycle 6): active admins read; owners and admins update the three rule
// columns. The table is never exposed to guests or the storefront.

/** Returns the configured Supabase client or fails with the setup error. */
function requireSupabase() {
  if (!supabase) throw new Error(supabaseConfigurationError);
  return supabase;
}

/** Loads the meal-plan pricing settings singleton. */
export async function getMealPlanPricingSettings() {
  const { data, error } = await requireSupabase().from("meal_plan_pricing_settings")
    .select(MEAL_PLAN_PRICING_SELECT)
    .eq("id", true).single();
  if (error) throw error;
  return data;
}

/**
 * Saves the pricing rules. `record` comes from `mealPlanPricingFormToRecord`
 * and holds only discount_bps, min_margin_bps and min_price_per_meal_kobo.
 * The database records who changed it and writes the audit row.
 */
export async function updateMealPlanPricingSettings(record) {
  const { data, error } = await requireSupabase().from("meal_plan_pricing_settings")
    .update(record)
    .eq("id", true)
    .select(MEAL_PLAN_PRICING_SELECT).single();
  if (error) throw error;
  return data;
}
