import { mealPlanQuoteSignature, priceMealPlan } from "../../../../packages/domain/src/mealPlanPricing.js";
import { substitutePlanMeals } from "../../../../packages/domain/src/mealPlanSubstitution.js";

import { OrderError } from "./errors.js";

// Meal Plan v2 (Cycle 9): the single server-side quote for fixed meal plans,
// shared by the public `quote-meal-plan` function and the order engine. It
// runs the Cycle 8 engines (substitutePlanMeals → priceMealPlan →
// mealPlanQuoteSignature) on rows read with the trusted service-role client.
//
// PRIVACY BOUNDARY: this is the only Edge Function module that reads cost
// prices and margin settings. The internal quote it returns carries cost
// totals and pricing flags; `toPublicQuote` is the only function allowed to
// shape a quote for customers, and it copies an explicit allowlist.

const PLAN_COLUMNS = "id,name,status,duration_days,included_slots";
const ITEM_COLUMNS = "meal_plan_id,day_number,meal_slot,product_id,variant_id";
// `category` tells whether the meal is customer-visible (its category is
// enabled); only visible meals may be used as swaps.
const PRODUCT_COLUMNS = "id,name,product_type,status,price_kobo,calories,sort_order,default_variant_id,allergens,allergens_confirmed,meal_slots,category:categories(is_enabled)";
const VARIANT_COLUMNS = "id,product_id,name,status,price_kobo,calories,sort_order,allergens,allergens_confirmed";
const COST_COLUMNS = "product_id,variant_id,cost_kobo";
const SETTINGS_COLUMNS = "discount_bps,min_margin_bps,min_price_per_meal_kobo";

/** Plan statuses customers can see and therefore quote. */
export const QUOTABLE_PLAN_STATUSES = Object.freeze(["available", "sold_out"]);

/** The only keys a public quote may contain (see `toPublicQuote`). */
export const PUBLIC_QUOTE_KEYS = Object.freeze([
  "id",
  "schedule",
  "unresolved",
  "planAllergens",
  "mealsTotalKobo",
  "discountKobo",
  "subtotalKobo",
  "appliedDiscountBps",
  "quoteSignature",
]);

/** Provides an empty query-shaped result when an ID batch has no members. */
function noRows() {
  return Promise.resolve({ data: [], error: null });
}

/** Converts an internal quote-data query failure to a safe staged order error. */
function loadFailure(cause) {
  return new OrderError("ORDER_CREATION_FAILED", "The meal plan could not be checked. Please try again.", {
    status: 500,
    stage: "meal_plan_quote",
    cause,
  });
}

/** Converts database integer-kobo representations to a safe number or `null`. */
function safeKobo(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** Returns a safe integer or `null` (calories, sort order). */
function safeInteger(value) {
  return Number.isSafeInteger(value) ? value : null;
}

/** Returns a string array, or an empty one for anything else. */
function stringList(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

/** Validates the singleton pricing row and returns the engine's settings shape. */
function pricingSettings(row) {
  const discountBps = safeInteger(row?.discount_bps);
  const minMarginBps = safeInteger(row?.min_margin_bps);
  const minPrice = row?.min_price_per_meal_kobo ?? null;
  const minPricePerMealKobo = minPrice === null ? null : safeKobo(minPrice);
  if (discountBps === null || minMarginBps === null || (minPrice !== null && minPricePerMealKobo === null)) {
    // The migration inserts the row and a trigger blocks its deletion, so a
    // missing or malformed row is a server fault, never "no rules".
    throw loadFailure(new Error("Meal-plan pricing settings are missing or invalid."));
  }
  return Object.freeze({ discountBps, minMarginBps, minPricePerMealKobo });
}

/**
 * Builds the quote context from already-loaded rows. Pure, so tests and the
 * random safety generator can run the real server path without a database.
 *
 * - `plans` / `itemsByPlan`: plan rows and their schedule rows by plan ID.
 * - `catalog`: the Cycle 8 `MealCatalog`. A meal whose category is disabled
 *   (not customer-visible) keeps its data but gets no swap slots, so it can
 *   stay scheduled (A10) but is never chosen as a replacement.
 * - `names`: `product:<id>` / `variant:<id>` → name, for order snapshots.
 * - `costs`: `product:<id>` / `variant:<id>` → cost kobo. Server-only.
 * - `settings`: the pricing rules. Server-only.
 *
 * @param {{ plans?: object[], items?: object[], products?: object[], variants?: object[], costs?: object[], settings: object|null }} rows
 */
export function buildMealPlanQuoteContext({ plans = [], items = [], products = [], variants = [], costs = [], settings }) {
  const planMap = new Map(plans.map((plan) => [plan.id, plan]));
  const itemsByPlan = new Map();
  for (const item of items) {
    if (!itemsByPlan.has(item.meal_plan_id)) itemsByPlan.set(item.meal_plan_id, []);
    itemsByPlan.get(item.meal_plan_id).push(item);
  }

  const names = new Map();
  const catalog = new Map();
  for (const row of products) {
    if (catalog.has(row.id)) continue;
    const visible = row.category?.is_enabled === true;
    names.set(`product:${row.id}`, row.name);
    catalog.set(row.id, {
      id: row.id,
      productType: row.product_type,
      status: row.status,
      priceKobo: safeKobo(row.price_kobo),
      allergens: stringList(row.allergens),
      allergensConfirmed: row.allergens_confirmed === true,
      mealSlots: visible ? stringList(row.meal_slots) : [],
      calories: safeInteger(row.calories),
      sortOrder: safeInteger(row.sort_order) ?? 0,
      defaultVariantId: row.default_variant_id ?? null,
      variants: [],
    });
  }
  const seenVariants = new Set();
  for (const row of variants) {
    const product = catalog.get(row.product_id);
    if (!product || seenVariants.has(row.id)) continue;
    seenVariants.add(row.id);
    names.set(`variant:${row.id}`, row.name);
    product.variants.push({
      id: row.id,
      status: row.status,
      priceKobo: safeKobo(row.price_kobo),
      allergens: stringList(row.allergens),
      allergensConfirmed: row.allergens_confirmed === true,
      calories: safeInteger(row.calories),
      sortOrder: safeInteger(row.sort_order) ?? 0,
    });
  }

  const costMap = new Map();
  for (const row of costs) {
    const cost = safeKobo(row.cost_kobo);
    // An unreadable cost is treated as missing (A7: no discount), never as zero.
    if (cost === null) continue;
    if (row.product_id) costMap.set(`product:${row.product_id}`, cost);
    else if (row.variant_id) costMap.set(`variant:${row.variant_id}`, cost);
  }

  return Object.freeze({
    plans: planMap,
    itemsByPlan,
    catalog,
    names,
    costs: costMap,
    settings: pricingSettings(settings),
  });
}

/**
 * Loads everything a quote needs with the trusted service-role client, in a
 * fixed number of queries whatever the plan or menu size:
 * 1. plans and their schedules;
 * 2. every available meal (swap candidates), every scheduled meal, all cost
 *    rows and the pricing settings;
 * 3. every option of those meals.
 * Catalog reads are skipped when none of the plans is published.
 *
 * @param {object} client Service-role Supabase client.
 * @param {string[]} planIds
 */
export async function loadMealPlanQuoteContext(client, planIds) {
  const ids = [...new Set(planIds)];
  const [plansResult, itemsResult] = await Promise.all([
    client.from("meal_plans").select(PLAN_COLUMNS).in("id", ids),
    client.from("meal_plan_items").select(ITEM_COLUMNS).in("meal_plan_id", ids),
  ]);
  const planFailure = [plansResult, itemsResult].find((result) => result.error);
  if (planFailure) throw loadFailure(planFailure.error);

  const plans = plansResult.data || [];
  const published = new Set(plans.filter((plan) => QUOTABLE_PLAN_STATUSES.includes(plan.status)).map((plan) => plan.id));
  // Hidden plans are read only so they can be rejected with a clear code.
  const items = (itemsResult.data || []).filter((item) => published.has(item.meal_plan_id));
  if (published.size === 0) {
    // Nothing can be quoted, so no catalog, cost or pricing data is read.
    return Object.freeze({
      plans: new Map(plans.map((plan) => [plan.id, plan])),
      itemsByPlan: new Map(),
      catalog: new Map(),
      names: new Map(),
      costs: new Map(),
      settings: null,
    });
  }

  const scheduledIds = [...new Set(items.map((item) => item.product_id))];
  const [candidates, scheduled, costs, settings] = await Promise.all([
    client.from("products").select(PRODUCT_COLUMNS).eq("status", "available"),
    scheduledIds.length ? client.from("products").select(PRODUCT_COLUMNS).in("id", scheduledIds) : noRows(),
    client.from("meal_costs").select(COST_COLUMNS),
    client.from("meal_plan_pricing_settings").select(SETTINGS_COLUMNS).eq("id", true).maybeSingle(),
  ]);
  const catalogFailure = [candidates, scheduled, costs, settings].find((result) => result.error);
  if (catalogFailure) throw loadFailure(catalogFailure.error);

  const products = [...(scheduled.data || []), ...(candidates.data || [])];
  const productIds = [...new Set(products.map((product) => product.id))];
  const variants = productIds.length
    ? await client.from("product_variants").select(VARIANT_COLUMNS).in("product_id", productIds)
    : { data: [], error: null };
  if (variants.error) throw loadFailure(variants.error);

  return buildMealPlanQuoteContext({
    plans,
    items,
    products,
    variants: variants.data || [],
    costs: costs.data || [],
    settings: settings.data,
  });
}

/** Maps a pure-engine failure to the matching staged order error. */
function quoteFailure(error) {
  if (error instanceof OrderError) return error;
  if (/too large/i.test(error?.message ?? "")) {
    return new OrderError("ORDER_VALUE_OUT_OF_RANGE", "The order is too large to calculate safely.", {
      status: 422,
      stage: "pricing",
      cause: error,
    });
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    // A scheduled meal or option is missing, unpriced or malformed. It can
    // never be reported as allergen-free or priced, so the plan can't be sold.
    return new OrderError("MEAL_PLAN_MEAL_UNAVAILABLE", "One of the meals in this plan is currently unavailable", {
      status: 409,
      stage: "meal_plan",
      cause: error,
    });
  }
  return new OrderError("ORDER_CREATION_FAILED", "The meal plan could not be priced. Please try again.", {
    status: 500,
    stage: "meal_plan_quote",
    cause: error,
  });
}

/**
 * Runs swap → price → signature for one plan and the customer's selected
 * allergens. Returns the full internal result, including cost totals and
 * pricing flags, which must never reach a customer: shape it with
 * `toPublicQuote` first. Throws a staged `OrderError` when a meal is missing
 * or unpriced, or a value is out of range.
 *
 * @param {ReturnType<typeof buildMealPlanQuoteContext>} context
 * @param {{ id: string }} plan
 * @param {string[]} allergies Validated, canonical allergen keys.
 */
export function quoteMealPlan(context, plan, allergies) {
  try {
    const items = (context.itemsByPlan.get(plan.id) || []).map((row) => ({
      dayNumber: row.day_number,
      mealSlot: row.meal_slot,
      productId: row.product_id,
      variantId: row.variant_id ?? null,
    }));
    const substitution = substitutePlanMeals({ items, catalog: context.catalog, allergies });
    const pricing = priceMealPlan({
      items: substitution.items,
      catalog: context.catalog,
      costs: context.costs,
      settings: context.settings,
    });
    const quoteSignature = mealPlanQuoteSignature({
      planId: plan.id,
      items: substitution.items,
      subtotalKobo: pricing.subtotalKobo,
    });
    return Object.freeze({ planId: plan.id, allergies: Object.freeze([...allergies]), substitution, pricing, quoteSignature });
  } catch (error) {
    throw quoteFailure(error);
  }
}

/**
 * The only function allowed to shape quote data for customers. Copies an
 * explicit allowlist (`PUBLIC_QUOTE_KEYS`): never cost totals, pricing flags,
 * margin settings or `marginChecked`.
 *
 * @param {ReturnType<typeof quoteMealPlan>} result
 */
export function toPublicQuote(result) {
  const { substitution, pricing } = result;
  return {
    id: result.planId,
    schedule: substitution.items.map((item) => ({
      dayNumber: item.dayNumber,
      mealSlot: item.mealSlot,
      productId: item.productId,
      variantId: item.variantId,
      replaced: item.replaced ? { productId: item.replaced.productId, variantId: item.replaced.variantId } : null,
      reasonAllergens: [...item.reasonAllergens],
    })),
    unresolved: substitution.unresolved.map((slot) => ({
      dayNumber: slot.dayNumber,
      mealSlot: slot.mealSlot,
      productId: slot.productId,
      variantId: slot.variantId,
      reason: slot.reason,
      allergens: [...slot.allergens],
    })),
    planAllergens: [...substitution.planAllergens],
    mealsTotalKobo: pricing.mealsTotalKobo,
    discountKobo: pricing.discountKobo,
    subtotalKobo: pricing.subtotalKobo,
    appliedDiscountBps: pricing.appliedDiscountBps,
    quoteSignature: result.quoteSignature,
  };
}

/** Returns the snapshot names of a meal and its option from the loaded rows. */
export function mealNames(context, productId, variantId = null) {
  return {
    productName: context.names.get(`product:${productId}`) ?? null,
    variantName: variantId ? context.names.get(`variant:${variantId}`) ?? null : null,
  };
}
