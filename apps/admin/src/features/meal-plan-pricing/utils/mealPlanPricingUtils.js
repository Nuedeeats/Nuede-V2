import { koboToNairaInput } from "@nuede/domain/currency";
import { applyMealPlanDiscount } from "@nuede/domain/meal-plan-pricing";
import { parseNairaToKobo } from "@nuede/validation/catalog";
import {
  basisPointsToPercentInput,
  MEAL_PLAN_MAX_DISCOUNT_BPS,
  MEAL_PLAN_MAX_MARGIN_BPS,
  mealPlanPricingFormSchema,
  percentToBasisPoints,
} from "@nuede/validation/meal-plan-pricing";

// Meal Plan v2 pricing settings (admin-only singleton). Pure helpers so the
// payload sent to Supabase can be tested without a browser or database.

// The only columns read. updated_by stays server-side (set by a trigger).
export const MEAL_PLAN_PRICING_SELECT = "discount_bps,min_margin_bps,min_price_per_meal_kobo,updated_at";

// The worked example on the settings page: ₦50,000 of meals.
export const PRICING_EXAMPLE_MEALS_TOTAL_KOBO = 5_000_000;

/** Maps the stored row to the settings form's text values. */
export function mealPlanPricingToFormValues(row) {
  return {
    discountPercent: basisPointsToPercentInput(row?.discount_bps ?? 0),
    minMarginPercent: basisPointsToPercentInput(row?.min_margin_bps ?? 0),
    minPricePerMealNgn: koboToNairaInput(row?.min_price_per_meal_kobo ?? null),
  };
}

/**
 * Maps validated form values to the update payload. Only the three columns
 * admins are granted UPDATE on are ever sent; percentages become exact basis
 * points and the optional minimum price becomes integer kobo or null.
 */
export function mealPlanPricingFormToRecord(values) {
  const minPrice = String(values.minPricePerMealNgn ?? "").trim();
  return {
    discount_bps: percentToBasisPoints(values.discountPercent, { maxBps: MEAL_PLAN_MAX_DISCOUNT_BPS }),
    min_margin_bps: percentToBasisPoints(values.minMarginPercent, { maxBps: MEAL_PLAN_MAX_MARGIN_BPS }),
    min_price_per_meal_kobo: minPrice === "" ? null : parseNairaToKobo(minPrice),
  };
}

/**
 * Builds the live worked example from the form values ("₦50,000 of meals →
 * customer pays ₦45,000"). Returns null while the values are invalid. Uses the
 * same A3 rounding the pricing engine uses; margin and minimum-price rules can
 * raise a real plan's price further.
 */
export function mealPlanPricingExample(values, mealsTotalKobo = PRICING_EXAMPLE_MEALS_TOTAL_KOBO) {
  const parsed = mealPlanPricingFormSchema.safeParse(values);
  if (!parsed.success) return null;
  const record = mealPlanPricingFormToRecord(parsed.data);
  return {
    mealsTotalKobo,
    ...applyMealPlanDiscount({ mealsTotalKobo, discountBps: record.discount_bps }),
    marginRuleOn: record.min_margin_bps > 0,
    minPricePerMealKobo: record.min_price_per_meal_kobo,
  };
}

/** Returns whether a Supabase failure means the account may not read or change pricing. */
export function isPricingPermissionError(error) {
  return ["42501", "PGRST301", "PGRST116"].includes(error?.code);
}

/** Translates pricing-settings failures into admin copy. */
export function mealPlanPricingErrorMessage(error) {
  if (isPricingPermissionError(error)) return "Only owners and administrators can change meal plan pricing.";
  if (error?.code === "23514") return "Check the values: the discount must be 0–50% and the minimum margin 0–90%.";
  return "Meal plan pricing could not be updated. No changes were made.";
}
