// Meal Plan v2 allergen substitution, shared by the storefront (preview), the
// Edge Functions (authoritative) and the admin (coverage preview). Edge
// Functions import this file by relative path, so it must stay pure and
// runtime-neutral: no I/O, no Date, no randomness, no React, Supabase,
// browser or Node-only APIs. The same inputs always give the same output,
// whatever the insertion order of the catalog Map.
import { ALLERGEN_KEYS, MEAL_SLOT_KEYS } from "../../validation/src/mealPlans.js";

/**
 * One option of a grouped meal.
 *
 * @typedef {object} CatalogVariant
 * @property {string} id
 * @property {string} status "available" | "sold_out" | "hidden"
 * @property {number|null} priceKobo
 * @property {string[]} allergens
 * @property {boolean} allergensConfirmed
 * @property {number|null} calories
 * @property {number} sortOrder
 */

/**
 * One meal as the substitution and pricing engines see it. Built by each
 * caller from its own data source (public menu, service-role query, admin
 * catalog). Never carries cost prices; those travel separately.
 *
 * @typedef {object} CatalogProduct
 * @property {string} id
 * @property {"standard"|"grouped"} productType
 * @property {string} status "available" | "sold_out" | "hidden"
 * @property {number|null} priceKobo Standard meals only; grouped meals are priced per option.
 * @property {string[]} allergens
 * @property {boolean} allergensConfirmed
 * @property {string[]} mealSlots Slots this meal may be swapped into.
 * @property {number|null} calories
 * @property {number} sortOrder
 * @property {string|null} defaultVariantId
 * @property {CatalogVariant[]} variants
 */

/** @typedef {Map<string, CatalogProduct>} MealCatalog */

/**
 * A scheduled meal in a plan.
 *
 * @typedef {object} PlanItem
 * @property {number} dayNumber
 * @property {string} mealSlot
 * @property {string} productId
 * @property {string|null} variantId
 */

const allergenOrder = new Map(ALLERGEN_KEYS.map((key, index) => [key, index]));
const slotOrder = new Map(MEAL_SLOT_KEYS.map((key, index) => [key, index]));

/** Returns unique known allergen keys in the canonical display order. */
function canonicalAllergens(keys) {
  return [...new Set(keys)]
    .filter((key) => allergenOrder.has(key))
    .sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right));
}

/** Compares two strings by code unit, independent of the host locale. */
function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Converts an integer-kobo price to a safe Number or `null`. Mirrors
 * `safeKobo` in `supabase/functions/_shared/order/catalog.js`, which also
 * accepts the digit strings PostgREST may return for `bigint`.
 */
function safeKobo(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** Returns a sort order as a finite number (missing values sort as 0). */
function sortOrderOf(record) {
  return Number.isFinite(record?.sortOrder) ? record.sortOrder : 0;
}

/**
 * Returns the option with `variantId` that belongs to `product`, or null.
 *
 * @param {CatalogProduct} product
 * @param {string|null} variantId
 * @returns {CatalogVariant|null}
 */
export function findMealVariant(product, variantId) {
  if (!variantId) return null;
  return (product?.variants ?? []).find((variant) => variant?.id === variantId) ?? null;
}

/**
 * Returns the canonical union of the meal's allergens and, when an option is
 * chosen, the option's allergens. Unknown keys are dropped.
 *
 * @param {CatalogProduct} product
 * @param {CatalogVariant|null} [variant]
 * @returns {readonly string[]}
 */
export function mealAllergens(product, variant = null) {
  const keys = [...(product?.allergens ?? []), ...(variant?.allergens ?? [])];
  return Object.freeze(canonicalAllergens(keys));
}

/**
 * Returns true only if the meal's allergen list is admin-confirmed and, when
 * an option is chosen, the option's list is confirmed too. An unconfirmed
 * empty list proves nothing, so it never counts as safe.
 *
 * @param {CatalogProduct} product
 * @param {CatalogVariant|null} [variant]
 * @returns {boolean}
 */
export function isMealConfirmed(product, variant = null) {
  if (product?.allergensConfirmed !== true) return false;
  return variant ? variant.allergensConfirmed === true : true;
}

/**
 * Mirrors the order engine's catalog checks (`validateOrderContext` in
 * `supabase/functions/_shared/order/catalog.js`): the meal is available; a
 * standard meal has no option and has a price; a grouped meal needs one of
 * its own options that is available and priced. A test checks the two
 * implementations agree; the server remains authoritative.
 *
 * @param {CatalogProduct} product
 * @param {CatalogVariant|null} [variant]
 * @returns {boolean}
 */
export function isMealOrderable(product, variant = null) {
  if (!product || product.status !== "available") return false;
  if (product.productType === "grouped") {
    // Same as the server's `variant.product_id === product.id` check.
    if (!variant || !findMealVariant(product, variant.id)) return false;
    return variant.status === "available" && safeKobo(variant.priceKobo) !== null;
  }
  if (variant) return false;
  return product.productType === "standard" && safeKobo(product.priceKobo) !== null;
}

/**
 * Returns the integer-kobo price of a meal: the standard meal's own price or
 * the chosen option's price for a grouped meal. Throws when it is missing.
 *
 * @param {CatalogProduct} product
 * @param {CatalogVariant|null} [variant]
 * @returns {number}
 */
export function mealPriceKobo(product, variant = null) {
  if (!product) throw new RangeError("The meal is not in the catalog.");
  const price = product.productType === "grouped" ? safeKobo(variant?.priceKobo) : safeKobo(product.priceKobo);
  if (price === null) {
    throw new RangeError(product.productType === "grouped"
      ? `Meal ${product.id} needs a priced option.`
      : `Meal ${product.id} has no price.`);
  }
  return price;
}

/** Returns the meal's calories (the option's for a grouped meal), or null when unknown. */
function mealCalories(product, variant) {
  const calories = product?.productType === "grouped" ? variant?.calories : product?.calories;
  return Number.isFinite(calories) ? calories : null;
}

/** Returns the meal's price, or null when it has none (used only for ranking). */
function rankingPrice(product, variant) {
  return product?.productType === "grouped" ? safeKobo(variant?.priceKobo) : safeKobo(product?.priceKobo);
}

/** Returns whether the meal contains none of the selected allergens. */
function isSafe(product, variant, allergySet) {
  return mealAllergens(product, variant).every((key) => !allergySet.has(key));
}

/** Returns whether a meal (and option) can be scheduled for this customer. */
function qualifies(product, variant, allergySet) {
  return isMealOrderable(product, variant) && isMealConfirmed(product, variant) && isSafe(product, variant, allergySet);
}

/**
 * Picks a grouped meal's option: the default if it qualifies, otherwise the
 * first qualifying option by `sortOrder`, then `id`. Returns null if none.
 */
function pickVariant(product, allergySet, excludedVariantId = null) {
  const eligible = (product.variants ?? [])
    .filter((variant) => variant && variant.id !== excludedVariantId && qualifies(product, variant, allergySet));
  if (eligible.length === 0) return null;
  const preferred = eligible.find((variant) => variant.id === product.defaultVariantId);
  if (preferred) return preferred;
  return [...eligible].sort((left, right) => sortOrderOf(left) - sortOrderOf(right) || compareText(left.id, right.id))[0];
}

/** Returns the meal's choice that qualifies for this customer, or null. */
function qualifyingChoice(product, allergySet) {
  if (product?.productType === "grouped") {
    const variant = pickVariant(product, allergySet);
    return variant ? { product, variant } : null;
  }
  return qualifies(product, null, allergySet) ? { product, variant: null } : null;
}

/** Orders numeric differences ascending with unknown (null) values last. */
function compareKnownFirst(left, right) {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return left - right;
}

/** Validates the substitution inputs and returns normalised allergies and sorted items. */
function normaliseInputs(items, catalog, allergies) {
  if (!Array.isArray(items)) throw new TypeError("Meal-plan items must be an array.");
  if (!(catalog instanceof Map)) throw new TypeError("The catalog must be a Map of product ID to meal.");
  if (!Array.isArray(allergies)) throw new TypeError("Allergies must be an array.");
  for (const key of allergies) {
    // A key the engine does not know could never be matched, so it would be
    // silently ignored. Refuse it instead of pretending the plan is safe.
    if (!allergenOrder.has(key)) throw new RangeError(`Unknown allergen: ${key}`);
  }
  const sorted = items.map((item) => {
    if (!Number.isInteger(item?.dayNumber) || item.dayNumber < 1) throw new RangeError("Day numbers start at 1.");
    if (!slotOrder.has(item.mealSlot)) throw new RangeError(`Unknown meal slot: ${item.mealSlot}`);
    if (typeof item.productId !== "string" || item.productId === "") throw new RangeError("Every scheduled meal needs a product ID.");
    return { dayNumber: item.dayNumber, mealSlot: item.mealSlot, productId: item.productId, variantId: item.variantId ?? null };
  }).sort((left, right) => (
    left.dayNumber - right.dayNumber
    || slotOrder.get(left.mealSlot) - slotOrder.get(right.mealSlot)
    || compareText(left.productId, right.productId)
    || compareText(left.variantId ?? "", right.variantId ?? "")
  ));
  return { allergySet: new Set(allergies), sorted };
}

/** Looks up a scheduled meal and its option, throwing when either is missing. */
function resolveScheduled(catalog, item) {
  const product = catalog.get(item.productId);
  // A meal missing from the catalog can never be reported as allergen-free.
  if (!product) throw new RangeError(`Meal ${item.productId} is not in the catalog.`);
  const variant = findMealVariant(product, item.variantId);
  if (item.variantId && !variant) throw new RangeError(`Option ${item.variantId} does not belong to meal ${item.productId}.`);
  return { product, variant };
}

/**
 * Removes the customer's selected allergens from a plan by deterministic
 * swaps (assumption A1). Items are processed by day, then breakfast, lunch,
 * dinner, snack. A meal is kept when no allergy is selected, or when it is
 * confirmed and contains none of them. Otherwise it is replaced by, in order:
 * another orderable, confirmed, safe option of the same grouped meal (the
 * default first, then `sortOrder`, then `id`); then another orderable meal
 * tagged for the slot with a confirmed, safe choice, ranked by not used
 * earlier the same day, fewest prior uses as a substitute, closest calories
 * (unknown last), closest price, `sortOrder`, then `id`. A slot with no
 * qualifying replacement is listed in `unresolved` and keeps its original
 * meal in `items`; callers must treat any unresolved slot as "cannot be
 * ordered". Swaps are for allergens only (A10): this function does not check
 * whether originals are orderable. Throws when a scheduled meal or option is
 * missing from the catalog, or an allergen key is unknown.
 *
 * @param {{ items: PlanItem[], catalog: MealCatalog, allergies?: string[] }} input
 * @returns {Readonly<{
 *   items: ReadonlyArray<PlanItem & { replaced: { productId: string, variantId: string|null }|null, reasonAllergens: string[] }>,
 *   unresolved: ReadonlyArray<PlanItem & { reason: "allergen"|"unconfirmed", allergens: string[] }>,
 *   substitutionCount: number,
 *   planAllergens: readonly string[],
 * }>}
 */
export function substitutePlanMeals({ items, catalog, allergies = [] }) {
  const { allergySet, sorted } = normaliseInputs(items, catalog, allergies);
  const products = [...catalog.values()];
  const usedByDay = new Map();
  const substituteUses = new Map();
  const resultItems = [];
  const unresolved = [];
  const resolvedAllergens = [];

  for (const item of sorted) {
    const original = resolveScheduled(catalog, item);
    let chosen = original;
    let replaced = null;
    let reasonAllergens = [];
    let failure = null;

    if (allergySet.size > 0 && !(isMealConfirmed(original.product, original.variant)
      && isSafe(original.product, original.variant, allergySet))) {
      const conflicts = mealAllergens(original.product, original.variant).filter((key) => allergySet.has(key));
      const sameMealVariant = original.product.productType === "grouped"
        ? pickVariant(original.product, allergySet, original.variant?.id ?? null)
        : null;

      let replacement = sameMealVariant ? { product: original.product, variant: sameMealVariant } : null;
      if (!replacement) {
        const usedToday = usedByDay.get(item.dayNumber) ?? new Set();
        const originalCalories = mealCalories(original.product, original.variant);
        const originalPrice = rankingPrice(original.product, original.variant);
        const ranked = products
          .filter((product) => product && product.id !== original.product.id
            && Array.isArray(product.mealSlots) && product.mealSlots.includes(item.mealSlot))
          .map((product) => qualifyingChoice(product, allergySet))
          .filter(Boolean)
          .map((choice) => {
            const calories = mealCalories(choice.product, choice.variant);
            const price = rankingPrice(choice.product, choice.variant);
            return {
              choice,
              usedToday: usedToday.has(choice.product.id),
              uses: substituteUses.get(choice.product.id) ?? 0,
              calorieGap: calories === null || originalCalories === null ? null : Math.abs(calories - originalCalories),
              priceGap: price === null || originalPrice === null ? null : Math.abs(price - originalPrice),
            };
          })
          .sort((left, right) => (
            Number(left.usedToday) - Number(right.usedToday)
            || left.uses - right.uses
            || compareKnownFirst(left.calorieGap, right.calorieGap)
            || compareKnownFirst(left.priceGap, right.priceGap)
            || sortOrderOf(left.choice.product) - sortOrderOf(right.choice.product)
            || compareText(left.choice.product.id, right.choice.product.id)
          ));
        replacement = ranked[0]?.choice ?? null;
      }

      if (replacement) {
        chosen = replacement;
        replaced = Object.freeze({ productId: item.productId, variantId: item.variantId });
        reasonAllergens = conflicts;
        substituteUses.set(chosen.product.id, (substituteUses.get(chosen.product.id) ?? 0) + 1);
      } else {
        failure = Object.freeze({
          dayNumber: item.dayNumber,
          mealSlot: item.mealSlot,
          productId: item.productId,
          variantId: item.variantId,
          reason: conflicts.length > 0 ? "allergen" : "unconfirmed",
          allergens: Object.freeze([...conflicts]),
        });
      }
    }

    resultItems.push(Object.freeze({
      dayNumber: item.dayNumber,
      mealSlot: item.mealSlot,
      productId: chosen.product.id,
      variantId: chosen.variant?.id ?? null,
      replaced,
      reasonAllergens: Object.freeze([...reasonAllergens]),
    }));

    if (failure) {
      unresolved.push(failure);
    } else {
      resolvedAllergens.push(...mealAllergens(chosen.product, chosen.variant));
      if (!usedByDay.has(item.dayNumber)) usedByDay.set(item.dayNumber, new Set());
      usedByDay.get(item.dayNumber).add(chosen.product.id);
    }
  }

  return Object.freeze({
    items: Object.freeze(resultItems),
    unresolved: Object.freeze(unresolved),
    substitutionCount: resultItems.filter(({ replaced }) => replaced !== null).length,
    planAllergens: Object.freeze(canonicalAllergens(resolvedAllergens)),
  });
}
