import { koboToNairaInput } from "@nuede/domain/currency";
import { derivePlanAllergens, findAllergyConflicts, recommendMealPlan } from "@nuede/domain/meal-plans";
import { calculateCartNutrition, calculateItemNutrition, calculateMealPlanNutrition } from "@nuede/domain/nutrition";
import { parseNairaToKobo } from "@nuede/validation/catalog";
import { GOAL_KEYS, GOALS, MEAL_PLAN_MAX_DAYS, MEAL_PLAN_MIN_DAYS, MEAL_SLOT_KEYS, MEAL_SLOTS } from "@nuede/validation/meal-plans";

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
    priceKobo: plan.price_kobo ?? null,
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
 * Mirrors the database publish guard and adds the admin-only orderability
 * check. Returns `{ ready, guardReady, reasons, filled, expected }`. Reasons
 * are in the order price, schedule, unorderable meals, unconfirmed allergens.
 * `guardReady` ignores orderability, matching exactly what the database
 * publish guard enforces (used for "Mark sold out").
 */
export function getPublishReadiness(plan, catalog) {
  const reasons = [];
  if (plan.priceKobo === null || plan.priceKobo === undefined) reasons.push("Set a price before publishing this plan.");
  const { filled, expected, complete } = scheduleCompletion(plan);
  if (!complete) reasons.push(`Fill every meal before publishing: ${filled} of ${expected} filled.`);
  const meals = itemsWithinShape(plan.items, plan.durationDays, plan.includedSlots).map((item) => resolveMeal(item, catalog));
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
    priceNgn: koboToNairaInput(plan?.price_kobo),
    durationDays: plan?.duration_days ?? 5,
    includedSlots: orderedSlots(plan?.included_slots || []),
    goalKeys: GOAL_KEYS.filter((key) => (plan?.goal_keys || []).includes(key)),
    status: plan?.status || "hidden",
  };
}

/**
 * Maps validated details to the only columns the details dialog writes. The
 * slug, length, slots and status travel through the form for validation but
 * are deliberately not written here.
 */
export function detailsFormToRecord(values) {
  return {
    name: values.name.trim(),
    tagline: values.tagline.trim(),
    description: values.description.trim(),
    price_kobo: values.priceNgn === "" ? null : parseNairaToKobo(values.priceNgn),
    goal_keys: GOAL_KEYS.filter((key) => values.goalKeys.includes(key)),
  };
}

/**
 * Builds the recommendation preview. With `includeHidden`, hidden plans are
 * treated as published so the setup can be checked before launch. A plan only
 * takes part when it is ready to publish (priced, complete, every meal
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
