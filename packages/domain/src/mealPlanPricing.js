// Meal Plan v2 pricing helpers shared by the admin app (and, from Cycle 8, the
// pricing engine). All money is integer kobo; percentages are integer basis
// points. BigInt is used for every multiplication and division so results are
// exact; inputs and outputs are safe-integer Numbers. Edge Functions import
// this file by relative path, so it must stay pure and runtime-neutral.
import { MEAL_SLOT_KEYS } from "../../validation/src/mealPlans.js";

import { findMealVariant, mealPriceKobo } from "./mealPlanSubstitution.js";

const BPS = 10_000n;

/** Converts a non-negative safe-integer kobo value to BigInt, or throws. */
function toKobo(value, label) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer number of kobo.`);
  }
  return BigInt(value);
}

/** Converts a BigInt back to a Number, throwing if it is not a safe integer. */
function toSafeNumber(value) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error("The amount is too large to process safely.");
  }
  return Number(value);
}

/** Divides with rounding toward negative infinity (BigInt `/` truncates toward zero). */
function floorDivide(numerator, denominator) {
  const quotient = numerator / denominator;
  return numerator % denominator !== 0n && (numerator < 0n) !== (denominator < 0n) ? quotient - 1n : quotient;
}

/**
 * A4: margin = (price − cost) ÷ price, in basis points, rounded down so the
 * admin never sees a margin higher than the true one. Returns null when there
 * is no price or the price is zero (the margin is undefined). Can be negative.
 *
 * @param {number|null|undefined} priceKobo
 * @param {number} costKobo
 * @returns {number|null}
 */
export function marginBasisPoints(priceKobo, costKobo) {
  const cost = toKobo(costKobo, "Cost");
  if (priceKobo === null || priceKobo === undefined) return null;
  const price = toKobo(priceKobo, "Price");
  if (price === 0n) return null;
  return toSafeNumber(floorDivide((price - cost) * BPS, price));
}

/**
 * Formats basis points as a percentage with at most two decimals:
 * 3200 → "32%", 750 → "7.5%", -1234 → "-12.34%".
 *
 * @param {number} bps
 * @returns {string}
 */
export function formatBasisPointsPercent(bps) {
  if (!Number.isSafeInteger(bps)) throw new Error("Basis points must be an integer.");
  const sign = bps < 0 ? "-" : "";
  const absolute = Math.abs(bps);
  const whole = Math.trunc(absolute / 100);
  const fraction = absolute % 100;
  const fractionText = fraction === 0 ? "" : `.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
  return `${sign}${whole}${fractionText}%`;
}

/**
 * Builds the admin editor hint shown under a meal's price and cost inputs.
 * `tone` is "warning" when the cost is at or above the price.
 *
 * @param {{ priceKobo: number|null|undefined, costKobo: number|null|undefined }} input
 * @returns {{ state: "no_cost"|"no_price"|"ok"|"at_or_above_price", tone: "neutral"|"warning", marginBps: number|null, message: string }}
 */
export function fullPriceMarginHint({ priceKobo, costKobo }) {
  if (costKobo === null || costKobo === undefined) {
    return { state: "no_cost", tone: "neutral", marginBps: null, message: "Enter a cost price to see the margin at full price." };
  }
  if (priceKobo === null || priceKobo === undefined) {
    toKobo(costKobo, "Cost");
    return { state: "no_price", tone: "neutral", marginBps: null, message: "Add a price to see the margin at full price." };
  }
  const marginBps = marginBasisPoints(priceKobo, costKobo);
  if (costKobo >= priceKobo) {
    return {
      state: "at_or_above_price",
      tone: "warning",
      marginBps,
      message: `Margin at full price: ${marginBps === null ? "none" : formatBasisPointsPercent(marginBps)}. The cost is at or above the price.`,
    };
  }
  return { state: "ok", tone: "neutral", marginBps, message: `Margin at full price: ${formatBasisPointsPercent(marginBps)}` };
}

/**
 * A3: applies a meal-plan discount to a meals total. The discount amount is
 * rounded down, the discounted price is rounded **up** to the nearest whole
 * naira (100 kobo), and the result never exceeds the undiscounted total.
 * This is only the discount step; margin and minimum-price rules (Cycle 8)
 * can raise the price further.
 *
 * @param {{ mealsTotalKobo: number, discountBps: number }} input
 * @returns {{ subtotalKobo: number, discountKobo: number }}
 */
export function applyMealPlanDiscount({ mealsTotalKobo, discountBps }) {
  const total = toKobo(mealsTotalKobo, "Meals total");
  if (!Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 10_000) {
    throw new Error("The discount must be between 0 and 10000 basis points.");
  }
  const discounted = total - ((total * BigInt(discountBps)) / BPS);
  const roundedUp = ((discounted + 99n) / 100n) * 100n;
  const subtotal = roundedUp > total ? total : roundedUp;
  return { subtotalKobo: toSafeNumber(subtotal), discountKobo: toSafeNumber(total - subtotal) };
}

// ---------------------------------------------------------------------------
// Cycle 8: the plan pricing engine and quote signature. Pure and
// deterministic: no I/O, no Date, no randomness.

/**
 * Pricing flags in the order they are reported. Same keys as the
 * `orders_meal_plan_pricing_flags_allowed` check (Cycle 6). Flags and cost
 * totals are admin/server-only and must never reach a customer.
 */
export const MEAL_PLAN_PRICING_FLAGS = Object.freeze([
  "discount_capped_by_margin",
  "below_margin_at_full_price",
  "min_price_floor_applied",
  "cost_missing",
]);

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Validates basis points as an integer in [min, max] and returns a BigInt, or throws. */
function toBps(value, label, { min = 0, max = 10_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be a whole number of basis points from ${min} to ${max}.`);
  }
  return BigInt(value);
}

/** Throws if a running BigInt total no longer fits a safe-integer Number. */
function assertSafeTotal(value) {
  if (value > MAX_SAFE) throw new Error("The amount is too large to process safely.");
  return value;
}

/** Divides non-negative BigInts, rounding up. */
function ceilDivide(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

/** Rounds a non-negative kobo BigInt up to a whole naira (100 kobo). */
function roundUpToNaira(value) {
  return ceilDivide(value, 100n) * 100n;
}

/** Returns the smaller of two BigInts. */
function minBigInt(left, right) {
  return left < right ? left : right;
}

/** Resolves a priced plan item to its catalog meal and option, or throws. */
function pricedMeal(catalog, item) {
  const product = catalog.get(item?.productId);
  if (!product) throw new RangeError(`Meal ${item?.productId} is not in the catalog.`);
  const variant = findMealVariant(product, item.variantId ?? null);
  if (item.variantId && !variant) throw new RangeError(`Option ${item.variantId} does not belong to meal ${item.productId}.`);
  return { product, variant };
}

/**
 * Returns the cost key for a meal: `variant:<id>` for a grouped meal's option,
 * otherwise `product:<id>`. A meal-level cost on a grouped meal is ignored,
 * because grouped meals are costed per option (Cycle 6 open question 2).
 *
 * @param {import("./mealPlanSubstitution.js").CatalogProduct} product
 * @param {import("./mealPlanSubstitution.js").CatalogVariant|null} variant
 * @returns {string|null} null for a grouped meal without an option.
 */
export function mealCostKey(product, variant) {
  if (product?.productType === "grouped") return variant ? `variant:${variant.id}` : null;
  return `product:${product.id}`;
}

/** Sums meal costs as a BigInt, returning null when any meal has no cost. */
function sumCosts(meals, costs) {
  let total = 0n;
  for (const { product, variant } of meals) {
    const key = mealCostKey(product, variant);
    const cost = key === null ? undefined : costs.get(key);
    if (cost === null || cost === undefined) return null;
    total = assertSafeTotal(total + toKobo(cost, "Cost"));
  }
  return total;
}

/**
 * Prices a (possibly swapped) meal plan. Each meal is priced at its own
 * price (A2); the admin discount is applied with A3 rounding; then the
 * margin rule (A4–A7) and the minimum price per meal can raise the price
 * back up, never above the meals total.
 *
 * `costs` maps `product:<id>` / `variant:<id>` to integer kobo, or is null
 * when the caller has no access to costs (browser preview). In preview mode
 * the margin rule cannot be evaluated: it is skipped, no `cost_missing` flag
 * is added and `marginChecked` is false, so the result is never final.
 * Only the server's result (with costs) is authoritative.
 *
 * Throws on a missing price, invalid settings or a value beyond the safe
 * integer range.
 *
 * @param {{
 *   items: Array<{ productId: string, variantId: string|null }>,
 *   catalog: import("./mealPlanSubstitution.js").MealCatalog,
 *   costs: Map<string, number>|null,
 *   settings: { discountBps: number, minMarginBps: number, minPricePerMealKobo: number|null },
 * }} input
 * @returns {Readonly<{
 *   mealsTotalKobo: number, discountKobo: number, subtotalKobo: number,
 *   appliedDiscountBps: number, costTotalKobo: number|null,
 *   flags: readonly string[], marginChecked: boolean,
 * }>}
 */
export function priceMealPlan({ items, catalog, costs = null, settings }) {
  if (!Array.isArray(items)) throw new TypeError("Meal-plan items must be an array.");
  if (!(catalog instanceof Map)) throw new TypeError("The catalog must be a Map of product ID to meal.");
  if (costs !== null && !(costs instanceof Map)) throw new TypeError("Costs must be a Map or null.");
  const discountBps = toBps(settings?.discountBps, "The discount");
  // 10000 bps of margin would need an infinite price; the database caps it at 9000.
  const minMarginBps = toBps(settings?.minMarginBps, "The minimum margin", { max: 9_999 });
  const minPerMeal = settings?.minPricePerMealKobo ?? null;
  const minPricePerMeal = minPerMeal === null ? null : toKobo(minPerMeal, "The minimum price per meal");

  // 1. Meals total at each meal's own price.
  const meals = items.map((item) => pricedMeal(catalog, item));
  let mealsTotal = 0n;
  for (const { product, variant } of meals) {
    mealsTotal = assertSafeTotal(mealsTotal + BigInt(mealPriceKobo(product, variant)));
  }
  const mealCount = BigInt(meals.length);

  // 2. A3: discount rounded down, discounted price rounded up to the naira, capped.
  const discounted = minBigInt(roundUpToNaira(mealsTotal - ((mealsTotal * discountBps) / BPS)), mealsTotal);

  // 3. Cost total, or null when costs are unavailable or incomplete.
  const costTotal = costs === null ? null : sumCosts(meals, costs);

  const flags = new Set();
  let subtotal;
  if (minMarginBps > 0n && costTotal === null && costs !== null) {
    // 4. A7: a margin rule is set but a meal has no cost, so no discount.
    subtotal = mealsTotal;
    flags.add("cost_missing");
  } else {
    // 5. Margin and minimum-price floors (preview mode skips the margin floor).
    const marginFloor = minMarginBps > 0n && costTotal !== null
      ? ceilDivide(costTotal * BPS, BPS - minMarginBps)
      : 0n;
    const minPriceFloor = minPricePerMeal === null ? 0n : minPricePerMeal * mealCount;
    subtotal = discounted;
    if (marginFloor > subtotal) {
      subtotal = marginFloor;
      flags.add("discount_capped_by_margin");
    }
    if (minPriceFloor > subtotal) {
      subtotal = minPriceFloor;
      flags.add("min_price_floor_applied");
    }
    subtotal = minBigInt(roundUpToNaira(subtotal), mealsTotal);
    if (marginFloor > mealsTotal) {
      // A6: below margin even at full price; sold at full price, admin warned.
      flags.delete("discount_capped_by_margin");
      flags.add("below_margin_at_full_price");
    }
  }

  // 6. The discount actually given.
  const discount = mealsTotal - subtotal;
  const appliedDiscountBps = mealsTotal === 0n ? 0n : (discount * BPS) / mealsTotal;

  return Object.freeze({
    mealsTotalKobo: toSafeNumber(mealsTotal),
    discountKobo: toSafeNumber(discount),
    subtotalKobo: toSafeNumber(subtotal),
    appliedDiscountBps: toSafeNumber(appliedDiscountBps),
    costTotalKobo: costTotal === null ? null : toSafeNumber(costTotal),
    flags: Object.freeze(MEAL_PLAN_PRICING_FLAGS.filter((flag) => flags.has(flag))),
    marginChecked: costs !== null,
  });
}

/** Encodes text as UTF-8 bytes without relying on runtime-specific globals. */
function utf8Bytes(text) {
  const bytes = [];
  for (const character of text) {
    const code = character.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return bytes;
}

/** Returns the FNV-1a 32-bit hash of UTF-8 text as 8 lowercase hex characters. */
function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (const byte of utf8Bytes(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const signatureSlotOrder = new Map(MEAL_SLOT_KEYS.map((key, index) => [key, index]));

/**
 * Builds the canonical quote text
 * `v1|<planId>|<day>:<slot>:<productId>:<variantId or ->;…|<subtotalKobo>`
 * from items sorted by day and slot. Exported for tests and diagnostics.
 *
 * @param {{ planId: string, items: Array<{ dayNumber: number, mealSlot: string, productId: string, variantId: string|null }>, subtotalKobo: number }} input
 * @returns {string}
 */
export function mealPlanQuoteText({ planId, items, subtotalKobo }) {
  if (typeof planId !== "string" || planId === "") throw new RangeError("A quote needs a plan ID.");
  if (!Array.isArray(items)) throw new TypeError("Meal-plan items must be an array.");
  toKobo(subtotalKobo, "Subtotal");
  const meals = items.map((item) => {
    if (!Number.isInteger(item?.dayNumber) || item.dayNumber < 1) throw new RangeError("Day numbers start at 1.");
    if (!signatureSlotOrder.has(item.mealSlot)) throw new RangeError(`Unknown meal slot: ${item.mealSlot}`);
    return item;
  }).sort((left, right) => (
    left.dayNumber - right.dayNumber || signatureSlotOrder.get(left.mealSlot) - signatureSlotOrder.get(right.mealSlot)
  )).map((item) => `${item.dayNumber}:${item.mealSlot}:${item.productId}:${item.variantId ?? "-"}`);
  return `v1|${planId}|${meals.join(";")}|${subtotalKobo}`;
}

/**
 * Returns a stable change-detection signature (FNV-1a 32-bit, 8 lowercase
 * hex characters) of the meals and price a customer was shown. It is not a
 * security token: the server always recomputes the quote and only uses this
 * to tell whether the customer saw the same meals and price.
 *
 * @param {{ planId: string, items: Array<{ dayNumber: number, mealSlot: string, productId: string, variantId: string|null }>, subtotalKobo: number }} input
 * @returns {string}
 */
export function mealPlanQuoteSignature(input) {
  return fnv1a32(mealPlanQuoteText(input));
}
