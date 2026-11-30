import {
  expandPlanSchedule,
  isMealPlanStartDateAllowed,
  mealPlanStartDateRange,
  planEndDate,
  requiresAllergyGuidance,
} from "../../../../packages/domain/src/mealPlans.js";
import { ALLERGENS, ALLERGEN_KEYS, DIETITIAN_PHONE, MEAL_SLOTS, MEAL_SLOT_KEYS } from "../../../../packages/validation/src/mealPlans.js";

import { validateOrderContext } from "./catalog.js";
import { OrderError } from "./errors.js";
import { loadMealPlanQuoteContext, mealNames, quoteMealPlan, toPublicQuote } from "./mealPlanQuote.js";

// Fixed meal plans (approved 2 November 2026), Meal Plan v2 (Cycle 9). The
// browser names a plan, a start date, its answers and the signature of the
// quote it showed; every meal, swap and price is recomputed here from
// trusted rows by the shared quote (`mealPlanQuote.js`).

// Per-meal failures from the shared catalog checks. For a fixed plan the
// customer cannot fix one meal, so they become one plan-level error.
const MEAL_ERROR_CODES = new Set([
  "PRODUCT_NOT_AVAILABLE",
  "INVALID_VARIANT",
  "VARIANT_NOT_AVAILABLE",
  "INVALID_ADDON",
  "ADDON_NOT_AVAILABLE",
]);

const allergenLabels = new Map(ALLERGENS.map(({ key, label }) => [key, label]));
const allergenOrder = new Map(ALLERGEN_KEYS.map((key, index) => [key, index]));
const slotLabels = new Map(MEAL_SLOTS.map(({ key, label }) => [key, label]));

/** Creates a plan-availability conflict (HTTP 409). */
function planUnavailable(cause) {
  return new OrderError("MEAL_PLAN_NOT_AVAILABLE", "This meal plan isn't available to order right now.", {
    status: 409,
    stage: "meal_plan",
    cause,
  });
}

/** Creates the single plan-level error used when any scheduled meal cannot be ordered. */
function mealUnavailable(cause) {
  return new OrderError("MEAL_PLAN_MEAL_UNAVAILABLE", "One of the meals in this plan is currently unavailable", {
    status: 409,
    stage: "meal_plan",
    cause,
  });
}

/** Returns a plan's included slots in breakfast, lunch, dinner, snack order. */
function canonicalSlots(slots) {
  return MEAL_SLOT_KEYS.filter((slot) => Array.isArray(slots) && slots.includes(slot));
}

/**
 * Checks that a plan row can be sold and its schedule has exactly one meal for
 * every day and included slot. Throws the matching 409 error otherwise.
 * Returns the plan's length and canonical slots. Meal Plan v2: the plan's
 * own `price_kobo` is deprecated and no longer read; the price is the sum of
 * its (possibly swapped) meals minus the meal-plan discount.
 */
export function assertMealPlanOffered(plan, items) {
  if (!plan || plan.status === "hidden") throw planUnavailable();
  if (plan.status === "sold_out") {
    throw new OrderError("MEAL_PLAN_SOLD_OUT", "This meal plan is sold out right now.", { status: 409, stage: "meal_plan" });
  }
  if (plan.status !== "available") throw planUnavailable();

  const durationDays = plan.duration_days;
  const includedSlots = canonicalSlots(plan.included_slots);
  if (!Number.isInteger(durationDays) || durationDays < 1 || includedSlots.length === 0) throw planUnavailable();

  // The database publish guard already requires a full schedule, but a plan
  // edited after publication must never be sold with a missing or extra meal.
  const rows = Array.isArray(items) ? items : [];
  const filled = new Set();
  for (const item of rows) {
    const key = `${item.day_number}:${item.meal_slot}`;
    const inPlan = Number.isInteger(item.day_number) && item.day_number >= 1 && item.day_number <= durationDays
      && includedSlots.includes(item.meal_slot);
    if (!inPlan || filled.has(key) || typeof item.product_id !== "string") throw planUnavailable();
    filled.add(key);
  }
  if (filled.size !== durationDays * includedSlots.length) throw planUnavailable();

  return { durationDays, includedSlots };
}

/** Returns the customer's declared allergens once each, in the shared allergen order. */
function sortedAllergies(allergies) {
  return [...new Set(allergies)]
    .filter((key) => allergenOrder.has(key))
    .sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right));
}

/** Builds the acknowledgement error for "other" allergies, which can't be checked automatically (A9). */
function acknowledgementRequired() {
  return new OrderError(
    "ALLERGY_ACKNOWLEDGEMENT_REQUIRED",
    `We can't automatically check your other allergies against this plan. Please read the allergy guidance, tick the acknowledgement, or speak to our dietitian on ${DIETITIAN_PHONE} before ordering.`,
    {
      status: 422,
      stage: "meal_plan",
      details: [{ path: "preferences.allergyAcknowledged", message: "Allergy guidance must be acknowledged." }],
    },
  );
}

/** Describes one unresolved slot for customers: "Day 2 lunch (Dairy)". */
function unresolvedLabel(slot) {
  const why = slot.reason === "allergen"
    ? slot.allergens.map((key) => allergenLabels.get(key) || key).join(", ")
    : "allergen information not confirmed";
  return `Day ${slot.dayNumber} ${(slotLabels.get(slot.mealSlot) || slot.mealSlot).toLowerCase()} (${why})`;
}

/**
 * Creates the 422 used when a slot has no safe, confirmed replacement. The
 * order is never filled with an unsafe meal (the safety invariant).
 */
function noSafeAlternative(unresolved) {
  const labels = unresolved.map(unresolvedLabel);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
  return new OrderError(
    "MEAL_PLAN_NO_SAFE_ALTERNATIVE",
    `We can't make this plan safe for your allergies: there's no safe swap for ${list}. Choose another plan, or speak to our dietitian on ${DIETITIAN_PHONE}.`,
    {
      status: 422,
      stage: "meal_plan",
      details: unresolved.map((slot) => ({
        path: "mealPlanId",
        message: `No safe swap for ${unresolvedLabel(slot)}.`,
        dayNumber: slot.dayNumber,
        mealSlot: slot.mealSlot,
        reason: slot.reason,
        allergens: [...slot.allergens],
      })),
    },
  );
}

/** Creates the 409 returned when the customer saw different meals or a different price. */
function quoteChanged(quote) {
  return new OrderError(
    "MEAL_PLAN_QUOTE_CHANGED",
    "This meal plan's meals or price have changed since you last saw it. Please check the updated plan and price before ordering.",
    {
      status: 409,
      stage: "meal_plan",
      details: [{ path: "quoteSignature", message: "The meal plan quote has changed.", quote }],
    },
  );
}

/**
 * LAST LINE OF DEFENCE for the safety invariant. Independently re-derives
 * every resolved meal's allergens (meal ∪ chosen option) straight from the
 * loaded catalog records, without the substitution engine's helpers. If any
 * selected allergen is present, or (when the customer selected any allergen)
 * any meal or chosen option is unconfirmed, or a meal or option can't be
 * found, the order fails with a 500 and is never persisted. This should be
 * unreachable; reaching it means the engine or its inputs are wrong.
 */
export function assertResolvedPlanSafe(catalog, items, allergies) {
  const selected = new Set(allergies);
  for (const item of items) {
    const product = catalog.get(item.productId);
    const variant = item.variantId
      ? (product?.variants || []).find((candidate) => candidate.id === item.variantId)
      : null;
    const missing = !product || (item.variantId && !variant);
    const found = [...(product?.allergens || []), ...(variant?.allergens || [])];
    const unsafe = found.some((key) => selected.has(key));
    const unconfirmed = selected.size > 0
      && (product?.allergensConfirmed !== true || (variant !== null && variant?.allergensConfirmed !== true));
    if (missing || unsafe || unconfirmed) {
      throw new OrderError("ORDER_CREATION_FAILED", "The meal plan could not be checked. Please try again.", {
        status: 500,
        stage: "meal_plan_safety",
        cause: new Error(`Safety re-check failed for day ${item.dayNumber} ${item.mealSlot}.`),
      });
    }
  }
}

/**
 * Applies every fixed-plan order rule to an already-loaded quote context, in
 * this order:
 * 1. plan offered and complete (409);
 * 2. start date inside the Africa/Lagos window (422);
 * 3. swaps and price from the shared quote; any slot without a safe,
 *    confirmed replacement → 422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`;
 * 4. the defensive safety re-check (500, never persisted);
 * 5. the customer's `quoteSignature` must match → else 409
 *    `MEAL_PLAN_QUOTE_CHANGED` with the fresh public quote;
 * 6. free-text "other" allergies need the acknowledgement (422, A9).
 * Selected allergens are never acknowledged away: they are swapped out or
 * the order is rejected.
 *
 * Returns the plan facts, the public-safe pricing summary plus the
 * admin-only cost total and flags (for the order snapshot only), the
 * normalized answers, and schedule items shaped like `flattenOrderItems`
 * output so the shared catalog checks run on every (swapped) meal.
 * `dependencies.quote` exists so tests can inject a bad engine result.
 */
export function resolveFixedMealPlan(request, context, { now = new Date(), quote = quoteMealPlan } = {}) {
  const plan = context.plans.get(request.mealPlanId) ?? null;
  const rows = context.itemsByPlan.get(request.mealPlanId) ?? [];
  const { durationDays, includedSlots } = assertMealPlanOffered(plan, rows);

  if (!isMealPlanStartDateAllowed(request.startDate, now)) {
    const { min, max } = mealPlanStartDateRange(now);
    throw new OrderError("INVALID_START_DATE", "Choose a start date from tomorrow up to 30 days ahead.", {
      status: 422,
      stage: "meal_plan",
      details: [{ path: "startDate", message: `Choose a date from ${min} to ${max}.` }],
    });
  }

  const { preferences } = request;
  const allergies = sortedAllergies(preferences.allergies);
  const otherAllergies = preferences.otherAllergies.trim() || null;

  const result = quote(context, plan, allergies);
  const { substitution, pricing } = result;
  if (substitution.unresolved.length > 0) throw noSafeAlternative(substitution.unresolved);

  assertResolvedPlanSafe(context.catalog, substitution.items, allergies);

  if (request.quoteSignature !== result.quoteSignature) throw quoteChanged(toPublicQuote(result));

  // Meal Plan v2: guidance is driven by "other" allergies alone (A9).
  const guidanceRequired = requiresAllergyGuidance({ conflicts: [], otherAllergies });
  if (guidanceRequired && preferences.allergyAcknowledged !== true) throw acknowledgementRequired();

  const resolvedBySlot = new Map(substitution.items.map((item) => [`${item.dayNumber}:${item.mealSlot}`, item]));
  const scheduled = expandPlanSchedule(request.startDate, substitution.items);
  return Object.freeze({
    plan: Object.freeze({
      id: plan.id,
      name: plan.name,
      durationDays,
      includedSlots: Object.freeze(includedSlots),
      allergens: substitution.planAllergens,
      startDate: request.startDate,
      endDate: planEndDate(request.startDate, durationDays),
    }),
    pricing: Object.freeze({
      mealsTotalKobo: pricing.mealsTotalKobo,
      discountKobo: pricing.discountKobo,
      subtotalKobo: pricing.subtotalKobo,
      appliedDiscountBps: pricing.appliedDiscountBps,
      substitutionCount: substitution.substitutionCount,
      // Admin-only: persisted on the order, never put in a response.
      costTotalKobo: pricing.costTotalKobo,
      flags: Object.freeze([...pricing.flags]),
    }),
    quoteSignature: result.quoteSignature,
    preferences: Object.freeze({
      goal: preferences.goal,
      allergies: Object.freeze(allergies),
      otherAllergies,
      allergyAcknowledged: preferences.allergyAcknowledged === true,
    }),
    // After swapping, no selected allergen remains, so there are no conflicts.
    allergy: Object.freeze({ conflicts: Object.freeze([]), guidanceRequired }),
    // Fixed plans have no add-ons and one serving per slot.
    items: Object.freeze(scheduled.map((entry) => {
      const resolved = resolvedBySlot.get(`${entry.dayNumber}:${entry.mealSlot}`);
      const replaced = resolved?.replaced ?? null;
      return {
        configuration: { productId: entry.productId, variantId: entry.variantId, addonIds: [], quantity: 1 },
        scheduledFor: entry.scheduledFor,
        mealSlot: entry.mealSlot,
        substitution: replaced ? Object.freeze({
          productId: replaced.productId,
          variantId: replaced.variantId,
          ...mealNames(context, replaced.productId, replaced.variantId),
          allergens: Object.freeze([...resolved.reasonAllergens]),
        }) : null,
      };
    })),
  });
}

/**
 * Loads the plan, its schedule, the swap catalog, costs and pricing rules
 * with the trusted service-role client (`loadMealPlanQuoteContext`), then
 * applies `resolveFixedMealPlan`. Hidden plans are readable here only so
 * they can be rejected with a clear code.
 */
export async function loadFixedMealPlan(client, request, { now = new Date(), loadContext = loadMealPlanQuoteContext } = {}) {
  const context = await loadContext(client, [request.mealPlanId]);
  return resolveFixedMealPlan(request, context, { now });
}

/**
 * Runs the shared per-meal catalog checks on a plan's meals, including every
 * swapped meal. Delivery-zone and payment-method errors pass through
 * unchanged; any meal problem becomes `MEAL_PLAN_MEAL_UNAVAILABLE`.
 */
export function validateMealPlanContext(request, items, context) {
  try {
    return validateOrderContext(request, items, context);
  } catch (error) {
    if (error instanceof OrderError && MEAL_ERROR_CODES.has(error.code)) throw mealUnavailable(error);
    throw error;
  }
}
