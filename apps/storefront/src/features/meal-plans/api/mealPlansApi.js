import { supabase, supabaseConfigurationError } from "../../../lib/supabaseClient.js";
import { getCatalogImageUrl } from "../../menu/api/menuApi.js";
import { normalizeMealPlanRow, PUBLIC_MEAL_PLAN_STATUSES } from "../utils/mealPlanModel.js";

// Only the customer-facing columns granted to guests. Meal Plan v2: the old
// fixed `price_kobo` is deprecated and never read; prices come from the
// server quote (quote-meal-plan). Items carry IDs only;
// meal names, prices, nutrition and allergens come from the existing public
// menu query so there is one catalog cache.
const mealPlanFields = [
  "id", "slug", "name", "tagline", "description", "image_path",
  "duration_days", "included_slots", "goal_keys", "status", "sort_order",
  "meal_plan_items(id,day_number,meal_slot,product_id,variant_id)",
].join(",");

/** Returns the configured Supabase client or fails with the setup error. */
function requireSupabase() {
  if (!supabase) throw new Error(supabaseConfigurationError);
  return supabase;
}

/**
 * Loads every published (`available` or `sold_out`) plan with its schedule in
 * one request and normalizes it. RLS also hides `hidden` plans from guests.
 */
export async function getPublicMealPlans() {
  const { data, error } = await requireSupabase()
    .from("meal_plans")
    .select(mealPlanFields)
    .in("status", PUBLIC_MEAL_PLAN_STATUSES)
    .order("sort_order")
    .order("name");
  if (error) throw new Error("Meal plans could not be loaded.", { cause: error });
  return (data || []).map((row) => normalizeMealPlanRow(row, getCatalogImageUrl));
}
