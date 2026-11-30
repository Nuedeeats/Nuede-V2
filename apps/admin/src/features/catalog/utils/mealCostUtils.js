import { fullPriceMarginHint } from "@nuede/domain/meal-plan-pricing";
import { koboToNairaInput } from "@nuede/domain/currency";
import { parseNairaToKobo } from "@nuede/validation/catalog";
import { MEAL_SLOT_KEYS } from "@nuede/validation/meal-plans";

// Meal Plan v2 (Cycle 7) admin helpers for swap-slot tags and cost prices.
// Cost data is admin-only: it is read and written through meal_costs, never
// through the shared product query, and must not reach any public code path.

// The exact columns the browser may send to meal_costs. They match the
// table's column grants (insert: product_id, variant_id, cost_kobo; update:
// cost_kobo). updated_by and updated_at are set by database triggers.
export const MEAL_COST_SELECT = "id,product_id,variant_id,cost_kobo,updated_at";

export const MEAL_SLOT_GAP_FILTERS = Object.freeze({ noCost: "no_cost", noSlots: "no_slots" });

export const dataGapFilterOptions = Object.freeze([
  { value: "all", label: "All meals" },
  { value: MEAL_SLOT_GAP_FILTERS.noCost, label: "No cost price" },
  { value: MEAL_SLOT_GAP_FILTERS.noSlots, label: "No swap slots" },
]);

/** Returns unique known meal-slot keys in breakfast → snack order. */
export function canonicalMealSlotKeys(keys = []) {
  const present = new Set(keys);
  return MEAL_SLOT_KEYS.filter((key) => present.has(key));
}

/** Returns the slot list with one key added or removed, in display order. */
export function toggleMealSlot(slots, key, checked) {
  const next = new Set(slots);
  if (checked) next.add(key);
  else next.delete(key);
  return canonicalMealSlotKeys([...next]);
}

/**
 * Converts the optional "Cost price (NGN)" input to integer kobo, or null when
 * blank. Uses the shared text-based parser; never float maths.
 */
export function costInputToKobo(value) {
  const text = String(value ?? "").trim();
  return text === "" ? null : parseNairaToKobo(text);
}

/** Converts a stored cost to the editor's NGN text ("" when there is no cost). */
export function costKoboToInput(costKobo) {
  return koboToNairaInput(costKobo ?? null);
}

/**
 * Builds the meal_costs insert payload for exactly one target. Only the three
 * granted columns are ever sent.
 *
 * @param {{ productId?: string|null, variantId?: string|null, costKobo: number }} input
 */
export function mealCostInsertRecord({ productId = null, variantId = null, costKobo }) {
  if (Boolean(productId) === Boolean(variantId)) {
    throw new Error("A cost price belongs to exactly one meal or one option.");
  }
  return { product_id: productId || null, variant_id: variantId || null, cost_kobo: assertCostKobo(costKobo) };
}

/** Builds the meal_costs update payload. Only cost_kobo is updatable. */
export function mealCostUpdateRecord(costKobo) {
  return { cost_kobo: assertCostKobo(costKobo) };
}

/** Returns a valid integer-kobo cost or throws. */
function assertCostKobo(costKobo) {
  if (!Number.isSafeInteger(costKobo) || costKobo < 0) {
    throw new Error("Cost prices must be a non-negative whole number of kobo.");
  }
  return costKobo;
}

/**
 * Indexes meal_costs rows for lookup. Standard meals are costed per meal and
 * grouped meals per option, so a meal-level row on a grouped meal is ignored.
 *
 * @param {Array<{ product_id: string|null, variant_id: string|null, cost_kobo: number }>|null|undefined} rows
 * @returns {{ products: Map<string, number>, variants: Map<string, number> }|null}
 */
export function indexMealCosts(rows) {
  if (!Array.isArray(rows)) return null;
  const products = new Map();
  const variants = new Map();
  for (const row of rows) {
    if (row.variant_id) variants.set(row.variant_id, row.cost_kobo);
    else if (row.product_id) products.set(row.product_id, row.cost_kobo);
  }
  return { products, variants };
}

/** Returns the stored cost for a standard meal, or null. */
export function productCostKobo(costIndex, productId) {
  return costIndex?.products.get(productId) ?? null;
}

/** Returns the stored cost for an option, or null. */
export function variantCostKobo(costIndex, variantId) {
  return costIndex?.variants.get(variantId) ?? null;
}

/** Margin hint for the editor, from the NGN inputs. Invalid text shows no hint. */
export function marginHintFromInputs({ priceNgn, costNgn }) {
  try {
    const priceText = String(priceNgn ?? "").trim();
    return fullPriceMarginHint({
      priceKobo: priceText === "" ? null : parseNairaToKobo(priceText),
      costKobo: costInputToKobo(costNgn),
    });
  } catch {
    return null;
  }
}

/** Available, customer-visible meals: the only ones the gap checks apply to. */
function isAvailableToCustomers(product) {
  return product?.status === "available";
}

/** Options a customer can currently order from an available grouped meal. */
function customerOrderableVariants(product) {
  return (product.product_variants || []).filter((variant) => variant.status === "available");
}

/**
 * Returns whether an available, customer-visible meal is missing a cost price:
 * the meal itself (standard) or any available option (grouped). Returns null
 * when costs could not be loaded, so callers never show a false gap.
 */
export function hasCostGap(product, costIndex) {
  if (!isAvailableToCustomers(product)) return false;
  if (!costIndex) return null;
  if (product.product_type === "grouped") {
    return customerOrderableVariants(product).some((variant) => !costIndex.variants.has(variant.id));
  }
  return !costIndex.products.has(product.id);
}

/** Returns whether an available, customer-visible meal has no swap slots. */
export function hasSlotGap(product) {
  if (!isAvailableToCustomers(product)) return false;
  return !Array.isArray(product.meal_slots) || product.meal_slots.length === 0;
}

/** Counts available meals without a cost price (null when costs are unavailable). */
export function countCostGaps(products = [], costIndex) {
  if (!costIndex) return null;
  return products.filter((product) => hasCostGap(product, costIndex) === true).length;
}

/** Counts available meals without any swap slot. */
export function countSlotGaps(products = []) {
  return products.filter((product) => hasSlotGap(product)).length;
}

/** Applies the "Data gaps" filter. "No cost price" matches nothing while costs are unavailable. */
export function matchesDataGapFilter(product, gap = "all", costIndex = null) {
  if (gap === MEAL_SLOT_GAP_FILTERS.noCost) return hasCostGap(product, costIndex) === true;
  if (gap === MEAL_SLOT_GAP_FILTERS.noSlots) return hasSlotGap(product);
  return true;
}

/** Writes "1 meal has" / "6 meals have" copy for the gap counts. */
export function mealCountPhrase(count) {
  return `${count} ${count === 1 ? "meal has" : "meals have"}`;
}

/** Owners and admins may change costs and pricing rules (A11, mirrors private.can_manage_meal_plan_pricing). */
export function canManageMealPlanPricing(role) {
  return ["owner", "admin"].includes(role);
}

/** Translates meal_costs failures into admin copy. */
export function mealCostErrorMessage(error) {
  const code = error?.code || error?.cause?.code;
  const text = [error?.message, error?.details, error?.hint, error?.constraint].filter(Boolean).join(" ");
  if (/meal_costs_grouped_product_forbidden|costed per option/i.test(text)) return "Grouped meals are costed per option. Enter a cost for each option instead.";
  if (code === "23505") return "A cost price already exists for this meal. Reload the menu and try again.";
  if (code === "23514") return "Enter a cost of zero or more.";
  if (["42501", "PGRST301"].includes(code)) return "Only owners and administrators can change cost prices.";
  return "The cost price could not be saved.";
}

/**
 * Resolves the cost field's access mode from the admin's role and the cost
 * query state: "loading", "unavailable" (load failed, e.g. permission),
 * "read" (may see but not change costs) or "edit".
 */
export function costFieldAccess({ canManage, costsQuery }) {
  if (costsQuery.isPending) return "loading";
  if (!costsQuery.isSuccess) return "unavailable";
  return canManage ? "edit" : "read";
}
