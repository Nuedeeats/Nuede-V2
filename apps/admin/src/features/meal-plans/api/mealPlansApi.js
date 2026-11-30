import { supabase, supabaseConfigurationError } from "../../../lib/supabaseClient.js";
import { removeCatalogImage, uploadCatalogImage } from "../../catalog/api/imageApi.js";

const mealFields = "id,name,product_type,status,price_kobo,calories,protein_g,carbohydrates_g,fat_g,allergens,allergens_confirmed,category:categories!products_category_fk(id,name,is_enabled)";
const optionFields = "id,product_id,name,status,price_kobo,calories,protein_g,carbohydrates_g,fat_g,allergens,allergens_confirmed";

// One request returns every plan, its schedule and each scheduled meal's
// current name, status, nutrition and allergens. The deprecated plan
// `price_kobo` is not read: Meal Plan v2 calculates the price from the meals.
const planFields = [
  "id", "slug", "name", "tagline", "description", "image_path",
  "duration_days", "included_slots", "goal_keys", "status", "sort_order", "updated_at",
  `meal_plan_items(id,day_number,meal_slot,product_id,variant_id,product:products!meal_plan_items_product_fk(${mealFields}),variant:product_variants!meal_plan_items_variant_fk(${optionFields}))`,
].join(",");

/** Returns the configured Supabase client or fails with the setup error. */
function requireSupabase() {
  if (!supabase) throw new Error(supabaseConfigurationError);
  return supabase;
}

/** Throws the original Supabase failure so callers keep its structured code. */
function throwIfError(error) {
  if (error) throw error;
}

/** Lists all meal plans, hidden ones included, in display order with their schedules. */
export async function listMealPlans() {
  const { data, error } = await requireSupabase().from("meal_plans").select(planFields)
    .order("sort_order").order("name");
  throwIfError(error);
  return data;
}

/** Reloads one plan with the same relationships as the list. */
async function readMealPlan(id) {
  const { data, error } = await requireSupabase().from("meal_plans").select(planFields).eq("id", id).single();
  throwIfError(error);
  return data;
}

/**
 * Saves a plan's editable details (name, tagline, description, goals)
 * and an optional image change. The slug, length, slots and status are never
 * written here. A new image is uploaded before the row changes and removed
 * again if the row update fails; the old image is removed only after the
 * database stops referencing it.
 */
export async function updateMealPlanDetails({ id, record, imageFile, removeImage = false, previousImagePath }) {
  const client = requireSupabase();
  let uploadedPath;
  if (imageFile) uploadedPath = await uploadCatalogImage({ file: imageFile, entityType: "meal-plan", entityId: id });
  const imagePath = uploadedPath || (removeImage ? null : previousImagePath || null);
  try {
    const { error } = await client.from("meal_plans").update({ ...record, image_path: imagePath }).eq("id", id).select("id").single();
    throwIfError(error);
  } catch (error) {
    if (uploadedPath) await removeCatalogImage(uploadedPath).catch(() => undefined);
    throw error;
  }
  if (previousImagePath && previousImagePath !== imagePath) {
    await removeCatalogImage(previousImagePath).catch(() => undefined);
  }
  return readMealPlan(id);
}

/** Changes a plan's status; the database publish guard refuses an unready plan. */
export async function updateMealPlanStatus({ id, status }) {
  const { error } = await requireSupabase().from("meal_plans").update({ status }).eq("id", id).select("id").single();
  throwIfError(error);
  return readMealPlan(id);
}

/**
 * Replaces a plan's length, included slots and every scheduled meal in one
 * database transaction through `save_meal_plan_schedule`.
 * `items` are `{ dayNumber, mealSlot, productId, variantId }`.
 */
export async function saveMealPlanSchedule({ id, durationDays, includedSlots, items }) {
  const { error } = await requireSupabase().rpc("save_meal_plan_schedule", {
    p_plan_id: id,
    p_duration_days: durationDays,
    p_included_slots: includedSlots,
    p_items: items.map((item) => ({
      day_number: item.dayNumber,
      meal_slot: item.mealSlot,
      product_id: item.productId,
      variant_id: item.variantId ?? null,
    })),
  });
  throwIfError(error);
  return readMealPlan(id);
}
