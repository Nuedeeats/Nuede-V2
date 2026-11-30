// Fixed meal-plan rules shared by the storefront, admin and Edge Functions.
// Edge Functions import this file by relative path, so it must stay pure and
// runtime-neutral: no React, Supabase, browser or Node-only APIs. The keys are
// imported by relative path from their single source in the validation package.
import { ALLERGEN_KEYS, MEAL_SLOT_KEYS } from "../../validation/src/mealPlans.js";

const allergenOrder = new Map(ALLERGEN_KEYS.map((key, index) => [key, index]));
const slotOrder = new Map(MEAL_SLOT_KEYS.map((key, index) => [key, index]));

/** Returns unique known allergen keys in the canonical display order. */
function canonicalAllergens(keys) {
  return [...new Set(keys)]
    .filter((key) => allergenOrder.has(key))
    .sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right));
}

/** Resolves a product from a Map, plain object or lookup function. */
function lookupProduct(catalogLookup, productId) {
  if (typeof catalogLookup === "function") return catalogLookup(productId);
  if (catalogLookup instanceof Map) return catalogLookup.get(productId);
  return catalogLookup?.[productId];
}

/**
 * Returns the union of allergens across every meal in a plan, in canonical
 * order. Each item contributes its product's allergens plus, when the item
 * names a variant, that variant's allergens. `catalogLookup` maps a product ID
 * to `{ allergens, variants: [{ id, allergens }] }` (Map, object or function).
 * Throws when a meal or named variant is missing, so an unknown meal can never
 * be reported as allergen-free.
 */
export function derivePlanAllergens(items = [], catalogLookup) {
  if (!Array.isArray(items)) throw new TypeError("Meal-plan items must be an array.");
  const found = [];
  for (const item of items) {
    const product = lookupProduct(catalogLookup, item?.productId);
    if (!product) throw new RangeError(`Meal ${item?.productId} is not in the catalog.`);
    found.push(...(product.allergens ?? []));
    if (item.variantId) {
      const variant = (product.variants ?? []).find(({ id }) => id === item.variantId);
      if (!variant) throw new RangeError(`Option ${item.variantId} does not belong to meal ${item.productId}.`);
      found.push(...(variant.allergens ?? []));
    }
  }
  return Object.freeze(canonicalAllergens(found));
}

/** Returns the customer's declared allergens that also appear in the plan, in canonical order. */
export function findAllergyConflicts(planAllergens = [], allergies = []) {
  const declared = new Set(allergies);
  return Object.freeze(canonicalAllergens(planAllergens.filter((key) => declared.has(key))));
}

/**
 * Returns whether the customer must see allergy guidance and acknowledge it.
 * Free-text "other" allergies always require guidance because they cannot be
 * checked against the plan automatically (Meal Plan v2 assumption A9).
 *
 * Meal Plan v2 (Cycle 9): the server is driven by "other" allergies alone and
 * calls this with `conflicts: []`, because selected allergens are swapped out
 * (or the order is rejected) and can no longer be acknowledged away. The
 * `conflicts` argument is kept, unchanged, only for the pre-v2 storefront
 * preview until Cycle 10 moves it to the server quote.
 */
export function requiresAllergyGuidance({ conflicts = [], otherAllergies = "" } = {}) {
  return conflicts.length > 0 || String(otherAllergies ?? "").trim() !== "";
}

/** Returns whether a plan can currently be recommended for ordering. */
function isRecommendable(plan) {
  return plan.status === "available" && plan.isOrderable !== false;
}

/** Validates a plan's optional substitution summary, or throws. */
function readResolution(resolution) {
  const { unresolvedCount, substitutionCount } = resolution ?? {};
  if (!Number.isSafeInteger(unresolvedCount) || unresolvedCount < 0
    || !Number.isSafeInteger(substitutionCount) || substitutionCount < 0) {
    throw new RangeError("A plan resolution needs non-negative unresolvedCount and substitutionCount.");
  }
  return { unresolvedCount, substitutionCount };
}

/**
 * Ranks plans for a customer's goal and declared allergies.
 *
 * Without `resolution` (the fixed-plan behaviour): plans without conflicts,
 * then plans matching the goal, then lowest `sortOrder`. `recommended` is the
 * first ranked plan that is available and has no conflicts; it is never a
 * plan containing a declared allergen. `allPlansConflict` is true when at
 * least one plan is orderable and every orderable plan conflicts, which is
 * when the dietitian guidance is shown. Plans need `{ id, status, sortOrder,
 * goalKeys, allergens }`; an optional `isOrderable: false` excludes a plan
 * whose meals are unavailable.
 *
 * Meal Plan v2: a plan may carry `resolution: { unresolvedCount,
 * substitutionCount }` from `substitutePlanMeals` for the same allergies.
 * Such a plan is blocked only by unresolved slots (its conflicts are swapped
 * away), and is recommendable when orderable with `unresolvedCount === 0`.
 * Ranking becomes: not blocked, goal match, fewer substitutions, then
 * `sortOrder`. When any plan carries `resolution`, each entry gains
 * `unresolvedCount` and `substitutionCount` (null for plans without one), and
 * the result gains `allPlansUnresolvable`: at least one plan is orderable and
 * every orderable plan has unresolved slots. Plans without `resolution` keep
 * the conflict rule. When no plan carries `resolution`, the output is
 * exactly what it was before Meal Plan v2.
 */
export function recommendMealPlan(plans = [], { goal = null, allergies = [] } = {}) {
  const withResolution = plans.some((plan) => plan?.resolution !== undefined && plan?.resolution !== null);
  const ranked = plans.map((plan) => {
    const conflicts = findAllergyConflicts(plan.allergens ?? [], allergies);
    const resolution = plan.resolution === undefined || plan.resolution === null ? null : readResolution(plan.resolution);
    const blocked = resolution ? resolution.unresolvedCount > 0 : conflicts.length > 0;
    const entry = {
      plan,
      conflicts,
      matchesGoal: goal !== null && (plan.goalKeys ?? []).includes(goal),
      recommendable: isRecommendable(plan) && !blocked,
    };
    if (withResolution) {
      entry.unresolvedCount = resolution?.unresolvedCount ?? null;
      entry.substitutionCount = resolution?.substitutionCount ?? null;
    }
    return { entry: Object.freeze(entry), blocked, substitutions: resolution?.substitutionCount ?? 0, unresolvable: Boolean(resolution && blocked) };
  }).sort((left, right) => (
    Number(left.blocked) - Number(right.blocked)
    || Number(right.entry.matchesGoal) - Number(left.entry.matchesGoal)
    || left.substitutions - right.substitutions
    || (left.entry.plan.sortOrder ?? 0) - (right.entry.plan.sortOrder ?? 0)
  ));

  const entries = ranked.map(({ entry }) => entry);
  const orderable = ranked.filter(({ entry }) => isRecommendable(entry.plan));
  const result = {
    recommended: entries.find((entry) => entry.recommendable) ?? null,
    ranked: Object.freeze(entries),
    allPlansConflict: orderable.length > 0 && orderable.every(({ entry }) => entry.conflicts.length > 0),
  };
  if (withResolution) {
    result.allPlansUnresolvable = orderable.length > 0 && orderable.every(({ unresolvable }) => unresolvable);
  }
  return Object.freeze(result);
}

/** Parses strict YYYY-MM-DD calendar text into UTC parts, or throws. */
function parseCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!match) throw new RangeError("Use a YYYY-MM-DD start date.");
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RangeError("Use a real calendar start date.");
  }
  return date;
}

/** Adds whole days to a calendar date and returns YYYY-MM-DD text. */
function addCalendarDays(calendarDate, amount) {
  // Calendar dates are advanced in UTC so the host time zone and daylight
  // saving can never shift a delivery day. Business dates are Africa/Lagos
  // dates chosen by the caller; this function only does calendar arithmetic.
  const date = parseCalendarDate(calendarDate);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

/** Returns the last calendar day of a plan that starts on `startDate`. */
export function planEndDate(startDate, durationDays) {
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    throw new RangeError("A meal plan lasts at least one day.");
  }
  return addCalendarDays(startDate, durationDays - 1);
}

export const MEAL_PLAN_BUSINESS_TIME_ZONE = "Africa/Lagos";
export const MEAL_PLAN_MAX_START_DAYS_AHEAD = 30;

const lagosDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: MEAL_PLAN_BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Returns the Africa/Lagos calendar date (YYYY-MM-DD) of an instant. */
export function lagosCalendarDate(now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new RangeError("Use a valid instant.");
  // formatToParts avoids relying on a locale's separator or digit order.
  const parts = Object.fromEntries(lagosDateFormatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Returns the inclusive window a plan may start in: tomorrow up to 30 days
 * after today, both as Africa/Lagos dates (assumption A2). YYYY-MM-DD strings
 * compare correctly as text.
 */
export function mealPlanStartDateRange(now = new Date()) {
  const today = lagosCalendarDate(now);
  return Object.freeze({
    today,
    min: addCalendarDays(today, 1),
    max: addCalendarDays(today, MEAL_PLAN_MAX_START_DAYS_AHEAD),
  });
}

/** Returns whether a YYYY-MM-DD start date is inside the allowed Lagos window. */
export function isMealPlanStartDateAllowed(startDate, now = new Date()) {
  try {
    parseCalendarDate(startDate);
  } catch {
    return false;
  }
  const { min, max } = mealPlanStartDateRange(now);
  return startDate >= min && startDate <= max;
}

/**
 * Expands plan items into dated slots ordered by day, then breakfast, lunch,
 * dinner, snack. Returns frozen `{ dayNumber, scheduledFor, mealSlot,
 * productId, variantId }` records; day 1 is `startDate`.
 */
export function expandPlanSchedule(startDate, items = []) {
  if (!Array.isArray(items)) throw new TypeError("Meal-plan items must be an array.");
  parseCalendarDate(startDate);
  return Object.freeze(items.map((item) => {
    if (!Number.isInteger(item?.dayNumber) || item.dayNumber < 1) throw new RangeError("Day numbers start at 1.");
    if (!slotOrder.has(item.mealSlot)) throw new RangeError(`Unknown meal slot: ${item.mealSlot}`);
    return Object.freeze({
      dayNumber: item.dayNumber,
      scheduledFor: addCalendarDays(startDate, item.dayNumber - 1),
      mealSlot: item.mealSlot,
      productId: item.productId,
      variantId: item.variantId ?? null,
    });
  }).sort((left, right) => left.dayNumber - right.dayNumber || slotOrder.get(left.mealSlot) - slotOrder.get(right.mealSlot)));
}
