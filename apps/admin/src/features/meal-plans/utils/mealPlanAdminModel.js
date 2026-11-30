import { formatBasisPointsPercent, marginBasisPoints, mealCostKey, priceMealPlan } from "@nuede/domain/meal-plan-pricing";
import { findMealVariant, mealPriceKobo, substitutePlanMeals } from "@nuede/domain/meal-plan-substitution";
import { derivePlanAllergens, findAllergyConflicts, recommendMealPlan } from "@nuede/domain/meal-plans";
import { calculateCartNutrition, calculateItemNutrition, calculateMealPlanNutrition } from "@nuede/domain/nutrition";
import { ALLERGEN_KEYS, ALLERGENS, GOAL_KEYS, GOALS, MEAL_PLAN_MAX_DAYS, MEAL_PLAN_MIN_DAYS, MEAL_SLOT_KEYS, MEAL_SLOTS } from "@nuede/validation/meal-plans";

import { ATTENTION_PRICING_FLAGS, marginLabel, pricingFlagMessages } from "./mealPlanPricingCopy.js";

// Pure admin rules for fixed meal plans. No React or Supabase: the page and
// dialogs pass in plan rows and the admin catalog (`useProducts()` rows).

const slotLabels = new Map(MEAL_SLOTS.map(({ key, label }) => [key, label]));
const goalLabels = new Map(GOALS.map(({ key, label }) => [key, label]));
const mealStatusLabels = Object.freeze({
  hidden: "Hidden",
  archived: "Archived",
  sold_out: "Sold out",
  price_pending: "Price pending",
  unavailable: "Unavailable",
});

export const MEAL_PLAN_STATUS_LABELS = Object.freeze({ available: "Published", sold_out: "Sold out", hidden: "Hidden" });

/** Returns the display label of a meal slot key. */
export function slotLabel(key) {
  return slotLabels.get(key) || key;
}

/** Returns the label of a catalog meal or option status ("Sold out", "Hidden"…). */
export function mealStatusLabel(status) {
  return status === "available" ? "Available" : mealStatusLabels[status] || status;
}

/**
 * Groups selectable meals by category name for the schedule picker. Archived
 * meals are left out unless `keepIds` names one already in the schedule.
 */
export function mealChoiceGroups(products = [], keepIds = []) {
  const keep = new Set(keepIds);
  const groups = new Map();
  for (const product of products) {
    if (product.status === "archived" && !keep.has(product.id)) continue;
    const name = product.category?.name || "Uncategorized";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(product);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, meals]) => ({ name, meals: [...meals].sort((left, right) => left.name.localeCompare(right.name)) }));
}

/** Returns the option preselected when a grouped meal is picked: its default, or its only option. */
export function initialVariantId(product) {
  if (product?.product_type !== "grouped") return null;
  const variants = product.product_variants || [];
  if (product.default_variant_id && variants.some(({ id }) => id === product.default_variant_id)) return product.default_variant_id;
  return variants.length === 1 ? variants[0].id : null;
}

/** Returns a sentence for every filled grouped-meal cell that still needs an option. */
export function missingOptionProblems(items, catalog) {
  return items
    .filter((item) => catalog.get(item.productId)?.product_type === "grouped" && !item.variantId)
    .map((item) => `Choose an option for ${catalog.get(item.productId).name} on day ${item.dayNumber} ${slotLabel(item.mealSlot).toLowerCase()}.`);
}

/** Returns the display label of a goal key. */
export function goalLabel(key) {
  return goalLabels.get(key) || key;
}

/** Returns unique known slot keys in breakfast, lunch, dinner, snack order. */
export function orderedSlots(slots = []) {
  const present = new Set(slots);
  return MEAL_SLOT_KEYS.filter((key) => present.has(key));
}

/** Returns the draft-cell key for one day and slot. */
export function scheduleKey(dayNumber, mealSlot) {
  return `${dayNumber}:${mealSlot}`;
}

/** Converts a database numeric to a JavaScript number, keeping unknown values null. */
function toNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Maps a product or option row to the domain nutrition record. */
function nutritionRecord(row) {
  return {
    calories: toNumberOrNull(row?.calories),
    proteinG: toNumberOrNull(row?.protein_g),
    carbohydratesG: toNumberOrNull(row?.carbohydrates_g),
    fatG: toNumberOrNull(row?.fat_g),
  };
}

/**
 * Builds a product lookup (Map of product ID to admin product row with its
 * `product_variants`). Meals embedded in plan items fill gaps first; full
 * catalog rows then replace them so current catalog edits always win.
 */
export function buildCatalogLookup(products = [], plans = []) {
  const lookup = new Map();
  for (const plan of plans) {
    for (const item of plan?.meal_plan_items || []) {
      if (!item.product) continue;
      const known = lookup.get(item.product.id) || { ...item.product, product_variants: [] };
      if (item.variant && !known.product_variants.some(({ id }) => id === item.variant.id)) {
        known.product_variants = [...known.product_variants, item.variant];
      }
      lookup.set(item.product.id, known);
    }
  }
  for (const product of products) lookup.set(product.id, product);
  return lookup;
}

/**
 * Returns why a scheduled meal cannot be ordered right now, or null. A meal is
 * orderable when it still exists, its category is enabled, it is available and
 * priced; a grouped meal's chosen option must also be available and priced.
 */
export function mealOrderabilityProblem(product, variant, variantId = variant?.id ?? null) {
  if (!product) return "No longer on the menu";
  if (product.category && product.category.is_enabled === false) return "Category disabled";
  if (product.status !== "available") return mealStatusLabels[product.status] || "Unavailable";
  if (product.product_type === "grouped") {
    if (!variantId) return "No option chosen";
    if (!variant) return "Option no longer exists";
    if (variant.status !== "available") return `Option ${String(mealStatusLabels[variant.status] || "unavailable").toLowerCase()}`;
    if (!Number.isSafeInteger(variant.price_kobo)) return "Option has no price";
    return null;
  }
  if (!Number.isSafeInteger(product.price_kobo)) return "No price";
  return null;
}

/** Adapts the admin catalog to the shared `derivePlanAllergens` lookup shape. */
function allergenLookup(catalog) {
  return (productId) => {
    const product = catalog.get(productId);
    if (!product) return undefined;
    return {
      allergens: product.allergens || [],
      variants: (product.product_variants || []).map(({ id, allergens }) => ({ id, allergens: allergens || [] })),
    };
  };
}

/** Returns whether an item names a meal (and option) that the catalog still has. */
function isKnownItem(item, catalog) {
  const product = catalog.get(item.productId);
  return Boolean(product) && (!item.variantId || (product.product_variants || []).some(({ id }) => id === item.variantId));
}

/**
 * Resolves one scheduled item against the catalog: names, nutrition (the
 * option's for grouped meals), allergens (meal plus option), whether the
 * allergen information is confirmed, and any orderability problem.
 */
export function resolveMeal(item, catalog) {
  const product = catalog.get(item.productId) || null;
  const variant = item.variantId ? (product?.product_variants || []).find(({ id }) => id === item.variantId) || null : null;
  const isGrouped = product?.product_type === "grouped";
  const nutrition = product
    ? calculateItemNutrition({ product: { isGrouped, ...nutritionRecord(product) }, variant: variant ? nutritionRecord(variant) : null })
    : calculateCartNutrition([]);
  const allergens = product && (!item.variantId || variant) ? derivePlanAllergens([item], allergenLookup(catalog)) : [];
  return Object.freeze({
    dayNumber: item.dayNumber,
    mealSlot: item.mealSlot,
    productId: item.productId,
    variantId: item.variantId ?? null,
    name: product?.name || "Unknown meal",
    variantName: variant?.name || null,
    nutrition,
    allergens,
    allergensConfirmed: product?.allergens_confirmed === true && (!item.variantId || variant?.allergens_confirmed === true),
    problem: mealOrderabilityProblem(product, variant, item.variantId ?? null),
  });
}

/** Converts a plan row's `meal_plan_items` to `{ dayNumber, mealSlot, productId, variantId }`. */
export function itemsFromPlan(plan) {
  return (plan?.meal_plan_items || []).map((item) => ({
    dayNumber: item.day_number,
    mealSlot: item.meal_slot,
    productId: item.product_id,
    variantId: item.variant_id ?? null,
  }));
}

/** Keeps only items inside the plan's length and slots, one per cell, sorted by day then slot. */
export function itemsWithinShape(items, durationDays, includedSlots) {
  const slots = new Set(includedSlots);
  const seen = new Set();
  return items
    .filter((item) => item.dayNumber >= 1 && item.dayNumber <= durationDays && slots.has(item.mealSlot))
    .filter((item) => {
      const key = scheduleKey(item.dayNumber, item.mealSlot);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => left.dayNumber - right.dayNumber || MEAL_SLOT_KEYS.indexOf(left.mealSlot) - MEAL_SLOT_KEYS.indexOf(right.mealSlot));
}

/** Normalizes a database plan row into the camelCase shape the admin model uses. */
export function normalizePlan(plan) {
  return Object.freeze({
    id: plan.id,
    slug: plan.slug,
    name: plan.name,
    tagline: plan.tagline || "",
    description: plan.description || "",
    imagePath: plan.image_path || null,
    durationDays: plan.duration_days,
    includedSlots: orderedSlots(plan.included_slots),
    goalKeys: GOAL_KEYS.filter((key) => (plan.goal_keys || []).includes(key)),
    status: plan.status,
    sortOrder: plan.sort_order ?? 0,
    items: itemsFromPlan(plan),
  });
}

/** Returns how many day × slot cells are filled out of how many the plan needs. */
export function scheduleCompletion({ durationDays, includedSlots, items }) {
  const filled = itemsWithinShape(items, durationDays, includedSlots).length;
  const expected = durationDays * includedSlots.length;
  return Object.freeze({ filled, expected, complete: filled === expected && expected > 0 });
}

/**
 * Builds the days × slots grid with each filled cell's resolved meal and each
 * day's nutrition total. Cells outside the plan's shape are left out.
 */
export function buildScheduleGrid({ durationDays, includedSlots, items }, catalog) {
  const slots = orderedSlots(includedSlots);
  const byKey = new Map(itemsWithinShape(items, durationDays, slots).map((item) => [scheduleKey(item.dayNumber, item.mealSlot), item]));
  return Array.from({ length: durationDays }, (_, index) => {
    const dayNumber = index + 1;
    const cells = slots.map((mealSlot) => {
      const key = scheduleKey(dayNumber, mealSlot);
      const item = byKey.get(key) || null;
      return Object.freeze({ key, dayNumber, mealSlot, item, meal: item ? resolveMeal(item, catalog) : null });
    });
    const nutrition = calculateCartNutrition(cells.filter((cell) => cell.meal).map((cell) => cell.meal.nutrition));
    return Object.freeze({ dayNumber, cells, nutrition });
  });
}

/** Returns the derived plan allergens: the union of every known scheduled meal and option. */
export function planAllergens({ durationDays, includedSlots, items }, catalog) {
  // Meals missing from the catalog are reported as publish problems instead.
  const known = itemsWithinShape(items, durationDays, includedSlots).filter((item) => isKnownItem(item, catalog));
  return derivePlanAllergens(known, allergenLookup(catalog));
}

/**
 * Returns plan nutrition: each day's total and the average per day across the
 * plan's full length (an empty slot counts as unknown, never as zero).
 */
export function planNutrition(plan, catalog) {
  const grid = buildScheduleGrid(plan, catalog);
  const days = grid.map((day) => day.cells.filter((cell) => cell.meal).map((cell) => cell.meal.nutrition));
  const result = calculateMealPlanNutrition({ days, durationDays: plan.durationDays });
  return Object.freeze({ perDay: grid.map((day) => day.nutrition), averageDaily: result.averageDaily, total: result.total });
}

/** Groups resolved meals that share a problem so each meal is reported once with its slots. */
function groupMeals(meals) {
  const grouped = new Map();
  for (const meal of meals) {
    const key = `${meal.productId}:${meal.variantId || ""}`;
    const label = meal.variantName ? `${meal.name} (${meal.variantName})` : meal.name;
    const entry = grouped.get(key) || { label, problem: meal.problem, slots: [] };
    entry.slots.push(`day ${meal.dayNumber} ${slotLabel(meal.mealSlot).toLowerCase()}`);
    grouped.set(key, entry);
  }
  return [...grouped.values()];
}

/** Returns one sentence per unorderable meal, naming where it is used. */
function unorderableMealReasons(meals) {
  return groupMeals(meals.filter((meal) => meal.problem)).map(({ label, problem, slots }) => `${label} is not currently orderable (${problem}) on ${slots.join(", ")}.`);
}

/** Returns one sentence per meal whose allergen information is not confirmed. */
function unconfirmedAllergenReasons(meals) {
  return groupMeals(meals.filter((meal) => !meal.allergensConfirmed && meal.problem !== "No longer on the menu"))
    .map(({ label }) => `Confirm the allergen information for ${label} on the Menu page.`);
}

/**
 * Returns whether a scheduled meal has the price the database publish guard
 * requires: a standard meal's own price, or the scheduled option's price for
 * a grouped meal. Meals missing from the catalog are reported elsewhere.
 */
function isScheduledMealPriced(item, catalog) {
  const product = catalog.get(item.productId);
  if (!product) return true;
  if (product.product_type === "grouped") {
    const variant = (product.product_variants || []).find(({ id }) => id === item.variantId);
    return Boolean(variant) && Number.isSafeInteger(variant.price_kobo);
  }
  return Number.isSafeInteger(product.price_kobo);
}

/**
 * Mirrors the database publish guard (Meal Plan v2: there is no plan price;
 * every scheduled meal must be priced) and adds the admin-only orderability
 * check. Returns `{ ready, guardReady, reasons, filled, expected }`. Reasons
 * are in the order schedule, meal prices, unorderable meals, unconfirmed
 * allergens. `guardReady` ignores orderability, matching exactly what the
 * database publish guard enforces (used for "Mark sold out").
 */
export function getPublishReadiness(plan, catalog) {
  const reasons = [];
  const { filled, expected, complete } = scheduleCompletion(plan);
  if (!complete) reasons.push(`Fill every meal before publishing: ${filled} of ${expected} filled.`);
  const inShape = itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots);
  if (!inShape.every((item) => isScheduledMealPriced(item, catalog))) reasons.push("Set a price for every meal in this plan before publishing.");
  const meals = inShape.map((item) => resolveMeal(item, catalog));
  const unorderable = unorderableMealReasons(meals);
  const unconfirmed = unconfirmedAllergenReasons(meals);
  const guardReady = reasons.length === 0 && unconfirmed.length === 0;
  reasons.push(...unorderable, ...unconfirmed);
  return Object.freeze({ ready: reasons.length === 0, guardReady, reasons: Object.freeze(reasons), filled, expected });
}

/**
 * Returns warnings for a plan customers can already see: meals that became
 * sold out, hidden or otherwise unorderable (customers cannot order the plan
 * until they are fixed) and meals whose allergens are no longer confirmed.
 * Hidden plans have no warnings; their problems are publish reasons instead.
 */
export function publishedPlanWarnings(plan, catalog) {
  if (plan.status === "hidden") return Object.freeze([]);
  const meals = itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots).map((item) => resolveMeal(item, catalog));
  const unorderable = unorderableMealReasons(meals).map((reason) => `${reason} Customers cannot order this plan until it is fixed.`);
  return Object.freeze([...unorderable, ...unconfirmedAllergenReasons(meals)]);
}

/**
 * Returns the status actions offered on a plan card. Publishing needs a fully
 * ready plan; marking sold out needs only what the database guard requires,
 * so a plan whose meal sold out can still be switched to sold out.
 */
export function planStatusActions(plan, readiness) {
  const actions = [];
  if (plan.status !== "available") {
    actions.push({ action: "publish", status: "available", label: plan.status === "sold_out" ? "Mark available" : "Publish", disabled: !readiness.ready });
  }
  if (plan.status !== "sold_out") actions.push({ action: "sold_out", status: "sold_out", label: "Mark sold out", disabled: !readiness.guardReady });
  if (plan.status !== "hidden") actions.push({ action: "hide", status: "hidden", label: "Hide", disabled: false });
  return Object.freeze(actions);
}

/** Creates the editable schedule draft: length, ordered slots and a cell map. */
export function createScheduleDraft(plan) {
  const cells = {};
  for (const item of plan.items) cells[scheduleKey(item.dayNumber, item.mealSlot)] = { productId: item.productId, variantId: item.variantId ?? null };
  return { durationDays: plan.durationDays, includedSlots: orderedSlots(plan.includedSlots), cells };
}

/** Returns the draft's saveable items: only cells inside its current length and slots. */
export function draftItems(draft) {
  const items = Object.entries(draft.cells)
    .filter(([, cell]) => cell?.productId)
    .map(([key, cell]) => {
      const [day, mealSlot] = key.split(":");
      return { dayNumber: Number(day), mealSlot, productId: cell.productId, variantId: cell.variantId ?? null };
    });
  return itemsWithinShape(items, draft.durationDays, draft.includedSlots);
}

/** Returns a copy of the draft with one cell set (or cleared with a null cell). */
export function setDraftCell(draft, dayNumber, mealSlot, cell) {
  const cells = { ...draft.cells };
  if (cell?.productId) cells[scheduleKey(dayNumber, mealSlot)] = { productId: cell.productId, variantId: cell.variantId ?? null };
  else delete cells[scheduleKey(dayNumber, mealSlot)];
  return { ...draft, cells };
}

/** Returns a draft with a new length and slot set; cells outside it are kept but not saved. */
export function reshapeDraft(draft, { durationDays = draft.durationDays, includedSlots = draft.includedSlots }) {
  const days = Math.min(MEAL_PLAN_MAX_DAYS, Math.max(MEAL_PLAN_MIN_DAYS, Number(durationDays) || MEAL_PLAN_MIN_DAYS));
  return { ...draft, durationDays: days, includedSlots: orderedSlots(includedSlots) };
}

/** Returns a draft in which every day repeats day 1's meals (an empty day-1 slot clears that slot). */
export function copyDayOneToEveryDay(draft) {
  let next = draft;
  for (const mealSlot of draft.includedSlots) {
    const source = draft.cells[scheduleKey(1, mealSlot)] || null;
    for (let day = 2; day <= draft.durationDays; day += 1) next = setDraftCell(next, day, mealSlot, source);
  }
  return next;
}

/** Returns whether two drafts would save different schedules. */
export function isDraftChanged(initial, current) {
  return JSON.stringify([initial.durationDays, initial.includedSlots, draftItems(initial)])
    !== JSON.stringify([current.durationDays, current.includedSlots, draftItems(current)]);
}

/** Maps a plan row to Edit details form defaults (`mealPlanAdminFormSchema`). */
export function planToDetailsFormValues(plan) {
  return {
    name: plan?.name || "",
    slug: plan?.slug || "",
    tagline: plan?.tagline || "",
    description: plan?.description || "",
    durationDays: plan?.duration_days ?? 5,
    includedSlots: orderedSlots(plan?.included_slots || []),
    goalKeys: GOAL_KEYS.filter((key) => (plan?.goal_keys || []).includes(key)),
    status: plan?.status || "hidden",
  };
}

/**
 * Maps validated details to the only columns the details dialog writes. The
 * slug, length, slots and status travel through the form for validation but
 * are deliberately not written here. The deprecated `price_kobo` column is
 * never written (Meal Plan v2 calculates the price from the meals).
 */
export function detailsFormToRecord(values) {
  return {
    name: values.name.trim(),
    tagline: values.tagline.trim(),
    description: values.description.trim(),
    goal_keys: GOAL_KEYS.filter((key) => values.goalKeys.includes(key)),
  };
}

/**
 * Builds the recommendation preview. With `includeHidden`, hidden plans are
 * treated as published so the setup can be checked before launch. A plan only
 * takes part when it is ready to publish (complete, every meal priced,
 * orderable and confirmed) and is not sold out, as on the storefront.
 */
export function previewRecommendation(plans, catalog, { goal = null, allergies = [], includeHidden = true } = {}) {
  const candidates = plans.map((plan) => {
    const readiness = getPublishReadiness(plan, catalog);
    const status = includeHidden && plan.status === "hidden" ? "available" : plan.status;
    return {
      id: plan.id,
      name: plan.name,
      status,
      sortOrder: plan.sortOrder,
      goalKeys: plan.goalKeys,
      allergens: planAllergens(plan, catalog),
      isOrderable: readiness.ready,
      readiness,
      originalStatus: plan.status,
    };
  });
  const result = recommendMealPlan(candidates, { goal, allergies });
  const ranked = result.ranked.map((entry) => Object.freeze({
    ...entry,
    excludedReason: entry.plan.status === "hidden"
      ? "Hidden"
      : entry.plan.status === "sold_out"
        ? "Sold out"
        : !entry.plan.isOrderable ? "Not ready to publish" : entry.conflicts.length ? "Contains a declared allergen" : null,
  }));
  return Object.freeze({ ...result, ranked, reason: result.recommended ? recommendationReason(result.recommended, { goal, allergies }) : null });
}

/** Explains why a plan was recommended, e.g. "Matches the goal: Build muscle · No declared allergens". */
export function recommendationReason(entry, { goal = null, allergies = [] } = {}) {
  const goalPart = goal === null
    ? "No goal chosen, so the first plan in display order"
    : entry.matchesGoal
      ? `Matches the goal: ${goalLabel(goal)}`
      : `No ready, allergy-safe plan matches ${goalLabel(goal)}; this is the next in display order`;
  const allergyPart = allergies.length ? "Contains none of the declared allergens" : "No declared allergens";
  return `${goalPart} · ${allergyPart}`;
}

/**
 * Translates meal-plan save failures into admin copy. Publish-guard and
 * schedule messages from the database are already written for this screen.
 */
export function mealPlanErrorMessage(error) {
  const message = String(error?.message || "");
  if (["42501", "PGRST301"].includes(error?.code) || /Active administrator access/i.test(message)) return "Your session is not authorized to change meal plans.";
  if (["23514", "22023", "P0002"].includes(error?.code) && message) return message;
  if (error?.code === "23503") return "A chosen meal or option no longer exists. Reload and choose again.";
  if (/Failed to fetch|network/i.test(message)) return "The network request failed. Check your connection and try again.";
  return message || "The meal plan could not be saved.";
}

/** Returns the declared allergens a plan contains, using the shared conflict rule. */
export function planConflicts(plan, catalog, allergies) {
  return findAllergyConflicts(planAllergens(plan, catalog), allergies);
}

// ---------------------------------------------------------------------------
// Meal Plan v2, Cycle 11: pricing preview, allergy check and allergen
// coverage. The admin may read costs and pricing settings (RLS, Cycle 6), so
// it runs the shared Cycle 8 engines locally. The catalog, cost map and
// settings below follow the same rules as the server's
// `buildMealPlanQuoteContext`, so the admin sees what customers will be
// charged. Cost and margin results stay inside the admin app.

const allergenLabels = new Map(ALLERGENS.map(({ key, label }) => [key, label]));

/** Returns the display label of an allergen key (unknown keys stay visible). */
export function allergenName(key) {
  return allergenLabels.get(key) || key;
}

/** Joins allergen keys as labels in the canonical order: "Dairy, Eggs". */
function allergenList(keys = []) {
  const present = new Set(keys);
  const known = ALLERGEN_KEYS.filter((key) => present.has(key));
  const unknown = [...present].filter((key) => !allergenLabels.has(key));
  return [...known, ...unknown].map(allergenName).join(", ");
}

/** Returns a non-negative safe-integer kobo amount, or null (digit strings accepted). */
function safeKobo(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** Returns a safe integer or null (calories, sort order). */
function safeInteger(value) {
  return Number.isSafeInteger(value) ? value : null;
}

/** Returns a string array, or an empty one for anything else. */
function stringList(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

/**
 * Maps the admin catalog lookup (`buildCatalogLookup`) to the Cycle 8
 * `MealCatalog`. A meal whose category is disabled keeps its data but gets no
 * swap slots, so it is never offered as a replacement (same rule as the
 * server). Non-available meals stay in the catalog because a plan may still
 * schedule them; the engine never picks them as swaps.
 *
 * @param {Map<string, object>} lookup
 * @returns {import("@nuede/domain/meal-plan-substitution").MealCatalog}
 */
export function toAdminMealCatalog(lookup) {
  const catalog = new Map();
  for (const row of lookup.values()) {
    if (!row?.id) continue;
    const visible = row.category?.is_enabled === true;
    catalog.set(row.id, Object.freeze({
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
      variants: Object.freeze((row.product_variants || []).map((variant) => Object.freeze({
        id: variant.id,
        status: variant.status,
        priceKobo: safeKobo(variant.price_kobo),
        allergens: stringList(variant.allergens),
        allergensConfirmed: variant.allergens_confirmed === true,
        calories: safeInteger(variant.calories),
        sortOrder: safeInteger(variant.sort_order) ?? 0,
      }))),
    }));
  }
  return catalog;
}

/**
 * Maps `meal_costs` rows to the engine's cost map (`product:<id>` /
 * `variant:<id>` → kobo). Returns null when costs could not be loaded, which
 * puts the engine in preview mode. An unreadable cost counts as missing (A7),
 * never as zero.
 *
 * @param {Array<{ product_id: string|null, variant_id: string|null, cost_kobo: unknown }>|null|undefined} rows
 * @returns {Map<string, number>|null}
 */
export function mealCostMap(rows) {
  if (!Array.isArray(rows)) return null;
  const costs = new Map();
  for (const row of rows) {
    const cost = safeKobo(row?.cost_kobo);
    if (cost === null) continue;
    if (row.product_id) costs.set(`product:${row.product_id}`, cost);
    else if (row.variant_id) costs.set(`variant:${row.variant_id}`, cost);
  }
  return costs;
}

/**
 * Maps the pricing settings row to the engine's settings, or null when it is
 * missing or out of range (never "no rules").
 *
 * @param {{ discount_bps: unknown, min_margin_bps: unknown, min_price_per_meal_kobo: unknown }|null|undefined} row
 * @returns {{ discountBps: number, minMarginBps: number, minPricePerMealKobo: number|null }|null}
 */
export function pricingSettingsFromRow(row) {
  if (!row) return null;
  const discountBps = row.discount_bps;
  const minMarginBps = row.min_margin_bps;
  const minPrice = row.min_price_per_meal_kobo ?? null;
  if (!Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 10_000) return null;
  if (!Number.isSafeInteger(minMarginBps) || minMarginBps < 0 || minMarginBps > 9_999) return null;
  const minPricePerMealKobo = minPrice === null ? null : safeKobo(minPrice);
  if (minPrice !== null && minPricePerMealKobo === null) return null;
  return Object.freeze({ discountBps, minMarginBps, minPricePerMealKobo });
}

/** Returns the items when every scheduled meal and option exists and is priced, otherwise null. */
function priceableItems(items, catalog) {
  for (const item of items) {
    const product = catalog.get(item.productId);
    if (!product) return null;
    const variant = findMealVariant(product, item.variantId ?? null);
    if (item.variantId && !variant) return null;
    try {
      mealPriceKobo(product, variant);
    } catch {
      return null;
    }
  }
  return items;
}

/** Counts distinct meals (or options) in the items that have no cost price. */
function missingCostCount(items, catalog, costs) {
  if (!costs) return null;
  const missing = new Set();
  for (const item of items) {
    const product = catalog.get(item.productId);
    const key = product ? mealCostKey(product, findMealVariant(product, item.variantId ?? null)) : null;
    if (key === null || !costs.has(key)) missing.add(key ?? `unknown:${item.productId}`);
  }
  return missing.size;
}

/**
 * Prices a set of plan items for the admin and adds margin and warnings.
 * Throws only on invalid inputs (callers check prices first).
 */
function pricedResult(items, { catalog, costs, settings }) {
  const result = priceMealPlan({ items, catalog, costs, settings });
  const costKnown = result.costTotalKobo !== null;
  const marginBps = costKnown ? marginBasisPoints(result.subtotalKobo, result.costTotalKobo) : null;
  const warnings = pricingFlagMessages(result.flags, {
    appliedDiscountBps: result.appliedDiscountBps,
    minMarginBps: settings.minMarginBps,
    missingCostCount: missingCostCount(items, catalog, costs),
  });
  return Object.freeze({
    mealsTotalKobo: result.mealsTotalKobo,
    discountKobo: result.discountKobo,
    subtotalKobo: result.subtotalKobo,
    appliedDiscountBps: result.appliedDiscountBps,
    discountLabel: formatBasisPointsPercent(result.appliedDiscountBps),
    costTotalKobo: result.costTotalKobo,
    marginBps,
    marginLabel: costs === null ? "Unavailable (cost prices could not be loaded)" : marginLabel(marginBps, { costKnown }),
    costsAvailable: costs !== null,
    flags: result.flags,
    warnings,
  });
}

/**
 * Previews what customers with no allergies pay for a plan: meals total,
 * discount, customer price, cost total and margin % at the customer price,
 * with the pricing flags as plain-language warnings. States:
 * - "ready": priced (costs may be unavailable: then no margin rule is applied
 *   and `costsAvailable` is false, so the admin is told the preview is partial);
 * - "incomplete": the schedule is not full;
 * - "unpriced": a scheduled meal or option has no price (or is missing);
 * - "settings_unavailable": the pricing settings could not be read.
 * `needsAttention` is true for incomplete or unpriced plans and for the
 * margin and cost warnings.
 *
 * @param {ReturnType<typeof normalizePlan>} plan
 * @param {{ catalog: import("@nuede/domain/meal-plan-substitution").MealCatalog, costs: Map<string, number>|null, settings: ReturnType<typeof pricingSettingsFromRow> }} context
 */
export function planPricingPreview(plan, { catalog, costs, settings }) {
  if (!settings) {
    return Object.freeze({ state: "settings_unavailable", needsAttention: false, message: "Meal plan pricing settings could not be loaded, so this plan's price can't be shown." });
  }
  const { filled, expected, complete } = scheduleCompletion(plan);
  if (!complete) {
    return Object.freeze({ state: "incomplete", needsAttention: true, message: `Fill every meal to see this plan's price: ${filled} of ${expected} filled.` });
  }
  const items = priceableItems(itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots), catalog);
  if (!items) {
    return Object.freeze({ state: "unpriced", needsAttention: true, message: "Set a price for every meal in this plan to see its price." });
  }
  const price = pricedResult(items, { catalog, costs, settings });
  const needsAttention = price.flags.some((flag) => ATTENTION_PRICING_FLAGS.includes(flag));
  return Object.freeze({ state: "ready", needsAttention, ...price });
}

/**
 * Summarises the pricing previews for the top of the Meal Plans page, e.g.
 * "2 of 5 plans need attention".
 *
 * @param {Array<ReturnType<typeof planPricingPreview>>} previews
 * @returns {Readonly<{ total: number, attention: number, tone: "success"|"warning"|"neutral", message: string }>}
 */
export function pricingAttentionSummary(previews = []) {
  const total = previews.length;
  if (previews.some((preview) => preview.state === "settings_unavailable")) {
    return Object.freeze({ total, attention: 0, tone: "neutral", message: "Plan prices can't be shown because the meal plan pricing settings could not be loaded." });
  }
  const attention = previews.filter((preview) => preview.needsAttention).length;
  const noun = total === 1 ? "plan" : "plans";
  if (attention === 0) return Object.freeze({ total, attention, tone: "success", message: `All ${total} ${noun} meet your pricing rules.` });
  return Object.freeze({ total, attention, tone: "warning", message: `${attention} of ${total} ${noun} ${attention === 1 ? "needs" : "need"} attention` });
}

/** Returns "Jollof Bowl (Rice)" for a meal and option from the admin lookup. */
function mealLabel(lookup, productId, variantId) {
  const product = lookup.get(productId);
  if (!product) return "Unknown meal";
  const variant = variantId ? (product.product_variants || []).find(({ id }) => id === variantId) : null;
  return variant ? `${product.name} (${variant.name})` : product.name;
}

/**
 * Runs the shared swap engine for a plan and a set of allergens, the way the
 * server does at checkout, and returns the substituted schedule (with the
 * storefront's "Swapped" / "Replaces …" wording), the slots that can't be
 * made safe and the price after swaps.
 *
 * States: "ready", "incomplete" (schedule not full) and "unavailable" (a
 * scheduled meal or option is no longer in the catalog). `price` is null when
 * a meal is unpriced or the settings are unavailable.
 *
 * @param {ReturnType<typeof normalizePlan>} plan
 * @param {{ lookup: Map<string, object>, catalog: import("@nuede/domain/meal-plan-substitution").MealCatalog, costs: Map<string, number>|null, settings: ReturnType<typeof pricingSettingsFromRow> }} context
 * @param {string[]} allergies
 */
export function planAllergyCheck(plan, { lookup, catalog, costs, settings }, allergies = []) {
  const { filled, expected, complete } = scheduleCompletion(plan);
  if (!complete) return Object.freeze({ state: "incomplete", message: `Fill every meal first: ${filled} of ${expected} filled.` });
  const items = itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots);
  let substitution;
  try {
    substitution = substitutePlanMeals({ items, catalog, allergies });
  } catch {
    return Object.freeze({ state: "unavailable", message: "A meal in this plan is no longer on the menu. Fix the plan's meals first." });
  }
  const unresolvedByKey = new Map(substitution.unresolved.map((slot) => [scheduleKey(slot.dayNumber, slot.mealSlot), slot]));
  const rows = substitution.items.map((item) => {
    const key = scheduleKey(item.dayNumber, item.mealSlot);
    const unresolved = unresolvedByKey.get(key) || null;
    const reason = item.reasonAllergens.length ? `contains ${allergenList(item.reasonAllergens).toLowerCase()}` : "allergen information not confirmed";
    return Object.freeze({
      key,
      dayNumber: item.dayNumber,
      mealSlot: item.mealSlot,
      slotLabel: slotLabel(item.mealSlot),
      meal: mealLabel(lookup, item.productId, item.variantId),
      swapped: Boolean(item.replaced),
      replacesText: item.replaced ? `Replaces ${mealLabel(lookup, item.replaced.productId, item.replaced.variantId)} · ${reason}` : null,
      unresolvedText: unresolved
        ? `Can't be made safe: ${unresolved.reason === "allergen" ? `contains ${allergenList(unresolved.allergens).toLowerCase()}` : "allergen information not confirmed"}`
        : null,
    });
  });
  let price = null;
  if (settings) {
    const swappedItems = substitution.items.map(({ dayNumber, mealSlot, productId, variantId }) => ({ dayNumber, mealSlot, productId, variantId }));
    if (priceableItems(swappedItems, catalog)) price = pricedResult(swappedItems, { catalog, costs, settings });
  }
  return Object.freeze({
    state: "ready",
    allergies: Object.freeze(ALLERGEN_KEYS.filter((key) => allergies.includes(key))),
    rows: Object.freeze(rows),
    substitutionCount: substitution.substitutionCount,
    unresolvedCount: substitution.unresolved.length,
    planAllergens: substitution.planAllergens,
    price,
  });
}

/** Builds one coverage cell's visible text, accessible label and status. */
function coverageCell(plan, allergen, catalog) {
  const base = { allergen: allergen.key, allergenLabel: allergen.label };
  const label = (text) => `${plan.name}, ${allergen.label}: ${text}`;
  if (!scheduleCompletion(plan).complete) {
    return Object.freeze({ ...base, status: "incomplete", count: 0, text: "—", label: label("schedule not complete") });
  }
  let substitution;
  try {
    substitution = substitutePlanMeals({ items: itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots), catalog, allergies: [allergen.key] });
  } catch {
    return Object.freeze({ ...base, status: "unavailable", count: 0, text: "—", label: label("a scheduled meal is no longer on the menu") });
  }
  const unresolved = substitution.unresolved.length;
  if (unresolved > 0) {
    const text = `${unresolved} ${unresolved === 1 ? "slot" : "slots"} can't be made safe`;
    return Object.freeze({ ...base, status: "unresolved", count: unresolved, text: `✗ ${text}`, label: label(text) });
  }
  const swaps = substitution.substitutionCount;
  if (swaps > 0) {
    const text = `${swaps} ${swaps === 1 ? "swap" : "swaps"}`;
    return Object.freeze({ ...base, status: "swaps", count: swaps, text, label: label(text) });
  }
  return Object.freeze({ ...base, status: "clear", count: 0, text: "✓ no swaps", label: label("no swaps needed") });
}

/**
 * Builds the coverage matrix: one row per plan (in the given order) and one
 * cell per single allergen (in the canonical allergen order). Each cell is
 * "✓ no swaps", "N swaps" or "✗ N slots can't be made safe", with an
 * accessible text label. Deterministic: the same plans and catalog always
 * give the same matrix.
 *
 * @param {Array<ReturnType<typeof normalizePlan>>} plans
 * @param {{ catalog: import("@nuede/domain/meal-plan-substitution").MealCatalog }} context
 */
export function allergenCoverageMatrix(plans, { catalog }) {
  return Object.freeze({
    allergens: ALLERGENS,
    rows: Object.freeze(plans.map((plan) => Object.freeze({
      planId: plan.id,
      planName: plan.name,
      cells: Object.freeze(ALLERGENS.map((allergen) => coverageCell(plan, allergen, catalog))),
    }))),
  });
}
