import {
  derivePlanAllergens,
  expandPlanSchedule,
  findAllergyConflicts,
  isMealPlanStartDateAllowed,
  mealPlanStartDateRange,
  planEndDate,
  requiresAllergyGuidance,
} from "../../../../packages/domain/src/mealPlans.js";
import { ALLERGENS, ALLERGEN_KEYS, DIETITIAN_PHONE, MEAL_SLOT_KEYS } from "../../../../packages/validation/src/mealPlans.js";

import { validateOrderContext } from "./catalog.js";
import { OrderError } from "./errors.js";

// Fixed meal plans (approved 2 November 2026). The browser names a plan, a
// start date and its answers; everything priced or scheduled is loaded here.
const PLAN_COLUMNS = "id,name,status,price_kobo,duration_days,included_slots";
const ITEM_COLUMNS = "day_number,meal_slot,product_id,variant_id";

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

/** Converts an internal meal-plan query failure to a safe staged order error. */
function loadFailure(error) {
  return new OrderError("ORDER_CREATION_FAILED", "The meal plan could not be checked. Please try again.", {
    status: 500,
    stage: "meal_plan",
    cause: error,
  });
}

/** Converts database integer-kobo representations to a safe number or `null`. */
function safeKobo(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** Returns a plan's included slots in breakfast, lunch, dinner, snack order. */
function canonicalSlots(slots) {
  return MEAL_SLOT_KEYS.filter((slot) => Array.isArray(slots) && slots.includes(slot));
}

/**
 * Checks that a plan row can be sold and its schedule has exactly one meal for
 * every day and included slot. Throws the matching 409 error otherwise.
 * Returns the plan's safe price, length and canonical slots.
 */
export function assertMealPlanOffered(plan, items) {
  if (!plan || plan.status === "hidden") throw planUnavailable();
  if (plan.status === "sold_out") {
    throw new OrderError("MEAL_PLAN_SOLD_OUT", "This meal plan is sold out right now.", { status: 409, stage: "meal_plan" });
  }
  if (plan.status !== "available") throw planUnavailable();

  const priceKobo = safeKobo(plan.price_kobo);
  if (priceKobo === null) throw planUnavailable();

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

  return { priceKobo, durationDays, includedSlots };
}

/** Returns the customer's declared allergens once each, in the shared allergen order. */
function sortedAllergies(allergies) {
  return [...new Set(allergies)]
    .filter((key) => allergenOrder.has(key))
    .sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right));
}

/** Builds the acknowledgement error, naming conflicts or explaining "other" allergies. */
function acknowledgementRequired(conflicts) {
  const reason = conflicts.length
    ? `This plan contains ${conflicts.map((key) => allergenLabels.get(key)).join(", ")}, which you told us you're allergic to.`
    : "We can't automatically check your other allergies against this plan.";
  return new OrderError(
    "ALLERGY_ACKNOWLEDGEMENT_REQUIRED",
    `${reason} Please read the allergy guidance, tick the acknowledgement, or speak to our dietitian on ${DIETITIAN_PHONE} before ordering.`,
    {
      status: 422,
      stage: "meal_plan",
      details: [{ path: "preferences.allergyAcknowledged", message: "Allergy guidance must be acknowledged." }],
    },
  );
}

/** Builds the `catalogLookup` map that `derivePlanAllergens` expects from loaded rows. */
function allergenLookup(products, variants) {
  const lookup = new Map((products || []).map((product) => [product.id, {
    allergens: Array.isArray(product.allergens) ? product.allergens : [],
    variants: [],
  }]));
  for (const variant of variants || []) {
    lookup.get(variant.product_id)?.variants.push({
      id: variant.id,
      allergens: Array.isArray(variant.allergens) ? variant.allergens : [],
    });
  }
  return lookup;
}

/**
 * Applies every fixed-plan order rule to already-loaded rows, in this order:
 * plan offered and complete (409), start date inside the Africa/Lagos window
 * (422), then the allergy guidance rule (422). Returns the plan facts, the
 * normalized customer answers, and schedule items shaped like
 * `flattenOrderItems` output so the shared catalog checks can run on them.
 */
export function resolveFixedMealPlan(request, { plan, items, products, variants }, { now = new Date() } = {}) {
  const { priceKobo, durationDays, includedSlots } = assertMealPlanOffered(plan, items);

  if (!isMealPlanStartDateAllowed(request.startDate, now)) {
    const { min, max } = mealPlanStartDateRange(now);
    throw new OrderError("INVALID_START_DATE", "Choose a start date from tomorrow up to 30 days ahead.", {
      status: 422,
      stage: "meal_plan",
      details: [{ path: "startDate", message: `Choose a date from ${min} to ${max}.` }],
    });
  }

  const planItems = items.map((item) => ({
    dayNumber: item.day_number,
    mealSlot: item.meal_slot,
    productId: item.product_id,
    variantId: item.variant_id ?? null,
  }));

  let planAllergens;
  try {
    planAllergens = derivePlanAllergens(planItems, allergenLookup(products, variants));
  } catch (error) {
    // A meal or option missing from the allergen read cannot be reported as
    // allergen-free; treat it as an unavailable meal instead.
    throw mealUnavailable(error);
  }

  const { preferences } = request;
  const allergies = sortedAllergies(preferences.allergies);
  const otherAllergies = preferences.otherAllergies.trim() || null;
  const conflicts = findAllergyConflicts(planAllergens, allergies);
  const guidanceRequired = requiresAllergyGuidance({ conflicts, otherAllergies });
  // The browser shows the same rule, but only this check is authoritative.
  if (guidanceRequired && preferences.allergyAcknowledged !== true) throw acknowledgementRequired(conflicts);

  const scheduled = expandPlanSchedule(request.startDate, planItems);
  return Object.freeze({
    plan: Object.freeze({
      id: plan.id,
      name: plan.name,
      priceKobo,
      durationDays,
      includedSlots: Object.freeze(includedSlots),
      allergens: planAllergens,
      startDate: request.startDate,
      endDate: planEndDate(request.startDate, durationDays),
    }),
    preferences: Object.freeze({
      goal: preferences.goal,
      allergies: Object.freeze(allergies),
      otherAllergies,
      allergyAcknowledged: preferences.allergyAcknowledged === true,
    }),
    allergy: Object.freeze({ conflicts, guidanceRequired }),
    // Fixed plans have no add-ons and one serving per slot (assumption A8).
    items: Object.freeze(scheduled.map((entry) => ({
      configuration: { productId: entry.productId, variantId: entry.variantId, addonIds: [], quantity: 1 },
      scheduledFor: entry.scheduledFor,
      mealSlot: entry.mealSlot,
    }))),
  });
}

/**
 * Loads a fixed plan, its schedule and each meal's allergens with the trusted
 * service-role client, then applies `resolveFixedMealPlan`. Hidden plans are
 * readable here only so they can be rejected with a clear code.
 */
export async function loadFixedMealPlan(client, request, { now = new Date() } = {}) {
  const [planResult, itemsResult] = await Promise.all([
    client.from("meal_plans").select(PLAN_COLUMNS).eq("id", request.mealPlanId).maybeSingle(),
    client.from("meal_plan_items").select(ITEM_COLUMNS).eq("meal_plan_id", request.mealPlanId),
  ]);
  const failed = [planResult, itemsResult].find((result) => result.error);
  if (failed) throw loadFailure(failed.error);

  const plan = planResult.data || null;
  const items = itemsResult.data || [];
  // Reject unsellable plans before spending more reads on allergens.
  assertMealPlanOffered(plan, items);

  const productIds = [...new Set(items.map((item) => item.product_id))];
  const variantIds = [...new Set(items.map((item) => item.variant_id).filter(Boolean))];
  const [productsResult, variantsResult] = await Promise.all([
    client.from("products").select("id,allergens").in("id", productIds),
    variantIds.length
      ? client.from("product_variants").select("id,product_id,allergens").in("id", variantIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const allergenFailure = [productsResult, variantsResult].find((result) => result.error);
  if (allergenFailure) throw loadFailure(allergenFailure.error);

  return resolveFixedMealPlan(request, {
    plan,
    items,
    products: productsResult.data || [],
    variants: variantsResult.data || [],
  }, { now });
}

/**
 * Runs the shared per-meal catalog checks on a plan's meals. Delivery-zone and
 * payment-method errors pass through unchanged; any meal problem becomes
 * `MEAL_PLAN_MEAL_UNAVAILABLE` (assumption A11).
 */
export function validateMealPlanContext(request, items, context) {
  try {
    return validateOrderContext(request, items, context);
  } catch (error) {
    if (error instanceof OrderError && MEAL_ERROR_CODES.has(error.code)) throw mealUnavailable(error);
    throw error;
  }
}
