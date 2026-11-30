import { substitutePlanMeals } from "@nuede/domain/meal-plan-substitution";

// Meal Plan v2 (Cycle 10): maps the cached public menu to the Cycle 8
// `CatalogProduct` shape so the browser can preview allergen swaps with the
// same pure engine the server uses. This is a preview only: the server quote
// (quote-meal-plan) and checkout decide, and they win whenever they differ.
// The public menu carries no cost or pricing-rule data, so the browser never
// prices a plan by itself.

/** Returns a safe non-negative integer or null (mirrors the server's mapping). */
function safeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Returns a finite sort order, defaulting to 0 like the server mapping. */
function sortOrderOf(value) {
  return Number.isSafeInteger(value) ? value : 0;
}

/**
 * Converts one normalized public menu product (`normalizeMenuProduct`) into a
 * Cycle 8 `CatalogProduct`. Raw statuses are kept (`available`, `sold_out`,
 * `price_pending`, …) so orderability matches the server. A grouped meal is
 * priced and counted per option, so its own price and calories are not used.
 *
 * @param {object} product Normalized menu product.
 * @returns {import("@nuede/domain/meal-plan-substitution").CatalogProduct}
 */
export function toCatalogProduct(product) {
  const grouped = product.productType === "grouped";
  return {
    id: product.id,
    productType: product.productType,
    status: product.status,
    priceKobo: grouped ? null : safeInteger(product.priceKobo),
    allergens: [...(product.allergens ?? [])],
    allergensConfirmed: product.allergensConfirmed === true,
    mealSlots: [...(product.mealSlots ?? [])],
    calories: grouped ? null : safeInteger(product.nutrition?.calories),
    sortOrder: sortOrderOf(product.sortOrder),
    defaultVariantId: product.defaultVariantId ?? null,
    variants: (product.variants ?? []).map((variant) => ({
      id: variant.id,
      status: variant.status,
      priceKobo: safeInteger(variant.priceKobo),
      allergens: [...(variant.allergens ?? [])],
      allergensConfirmed: variant.allergensConfirmed === true,
      calories: safeInteger(variant.nutrition?.calories),
      sortOrder: sortOrderOf(variant.sortOrder),
    })),
  };
}

/**
 * Builds the `MealCatalog` (a `Map` keyed by product ID) from the public menu.
 *
 * @param {object[]} products Normalized menu products.
 * @returns {Map<string, import("@nuede/domain/meal-plan-substitution").CatalogProduct>}
 */
export function buildMealCatalog(products = []) {
  const catalog = new Map();
  for (const product of products) {
    if (product?.id && !catalog.has(product.id)) catalog.set(product.id, toCatalogProduct(product));
  }
  return catalog;
}

/**
 * Previews a plan's allergen swaps in the browser with the shared engine.
 * Returns the engine's result (`items`, `unresolved`, `substitutionCount`,
 * `planAllergens`), or null when a scheduled meal or option is no longer on
 * the public menu: such a plan is already shown as unavailable, and a missing
 * meal can never be previewed as safe.
 *
 * @param {{ items: object[] }} plan Normalized or hydrated plan.
 * @param {Map<string, object>} catalog From `buildMealCatalog`.
 * @param {string[]} allergies Selected allergen keys.
 */
export function previewPlanSubstitution(plan, catalog, allergies = []) {
  try {
    const items = plan.items.map(({ dayNumber, mealSlot, productId, variantId }) => ({ dayNumber, mealSlot, productId, variantId: variantId ?? null }));
    return substitutePlanMeals({ items, catalog, allergies });
  } catch {
    return null;
  }
}

/**
 * Returns `{ unresolvedCount, substitutionCount }` for `recommendMealPlan`,
 * or null when the plan could not be previewed.
 */
export function resolutionSummary(substitution) {
  if (!substitution) return null;
  return Object.freeze({ unresolvedCount: substitution.unresolved.length, substitutionCount: substitution.substitutionCount });
}
