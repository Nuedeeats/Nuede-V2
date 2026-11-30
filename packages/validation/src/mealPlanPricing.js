import { z } from "zod";

import { parseNairaToKobo } from "./catalog.js";

// Meal Plan v2 pricing settings (public.meal_plan_pricing_settings). Admin-only:
// nothing in this module is used by the storefront. Percentages are stored as
// integer basis points (1% = 100 bps) and entered with at most two decimals.

export const BASIS_POINTS_PER_PERCENT = 100;
export const MAX_BASIS_POINTS = 10_000;
// A8: the meal-plan discount is capped at 50%. Mirrors meal_plan_pricing_settings_discount_range.
export const MEAL_PLAN_MAX_DISCOUNT_BPS = 5_000;
// Mirrors meal_plan_pricing_settings_margin_range (0–90%).
export const MEAL_PLAN_MAX_MARGIN_BPS = 9_000;

const percentPattern = /^\d+(\.\d{1,2})?$/;
const moneyPattern = /^\d+(\.\d{1,2})?$/;
const percentFormatMessage = "Enter a percentage of zero or more with no more than two decimal places.";

/**
 * Parses percentage text to exact basis points as a BigInt, or returns null
 * when the text is not a non-negative number with at most two decimals.
 * The digits are read as text; a float is never multiplied.
 */
function parsePercentText(value) {
  const normalized = String(value ?? "").trim();
  if (!percentPattern.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return (BigInt(whole) * 100n) + BigInt(fraction.padEnd(2, "0"));
}

/**
 * Converts admin-entered percentage text (for example "7.5") to integer basis
 * points (750). Throws on malformed text, negatives, more than two decimals,
 * or a value above `maxBps`.
 *
 * @param {string|number} value
 * @param {{ maxBps?: number }} [options]
 * @returns {number}
 */
export function percentToBasisPoints(value, { maxBps = MAX_BASIS_POINTS } = {}) {
  const bps = parsePercentText(value);
  if (bps === null) throw new Error(percentFormatMessage);
  if (bps > BigInt(maxBps)) throw new Error(`Enter ${basisPointsToPercentInput(maxBps)}% or less.`);
  return Number(bps);
}

/**
 * Converts integer basis points to the shortest exact percentage text for an
 * admin input: 0 → "0", 750 → "7.5", 1234 → "12.34", 5000 → "50".
 *
 * @param {number} bps
 * @returns {string}
 */
export function basisPointsToPercentInput(bps) {
  if (!Number.isSafeInteger(bps) || bps < 0) throw new Error("Basis points must be a non-negative integer.");
  const whole = Math.trunc(bps / 100);
  const fraction = bps % 100;
  if (fraction === 0) return String(whole);
  return `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
}

/** Builds a required percentage field limited to `maxBps`. */
function percentField(label, maxBps) {
  return z.string().trim()
    .min(1, `Enter ${label}. Use 0 to turn it off.`)
    .refine((value) => parsePercentText(value) !== null, percentFormatMessage)
    .refine((value) => {
      const bps = parsePercentText(value);
      return bps === null || bps <= BigInt(maxBps);
    }, `Use ${basisPointsToPercentInput(maxBps)}% or less.`);
}

/** Returns whether optional NGN text converts to safe integer kobo. */
function isSafeOptionalNaira(value) {
  if (value === "") return true;
  if (!moneyPattern.test(value)) return false;
  try {
    parseNairaToKobo(value);
    return true;
  } catch {
    return false;
  }
}

export const mealPlanPricingFormSchema = z.object({
  discountPercent: percentField("a discount", MEAL_PLAN_MAX_DISCOUNT_BPS),
  minMarginPercent: percentField("a minimum margin", MEAL_PLAN_MAX_MARGIN_BPS),
  // Blank turns the minimum price off (stored as null).
  minPricePerMealNgn: z.string().trim().refine(
    isSafeOptionalNaira,
    "Enter a non-negative NGN amount with no more than two decimal places, or leave it blank.",
  ),
}).strict();
