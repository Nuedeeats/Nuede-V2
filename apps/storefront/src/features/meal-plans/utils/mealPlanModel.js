import {
  derivePlanAllergens,
  planEndDate,
  recommendMealPlan,
  requiresAllergyGuidance,
} from "@nuede/domain/meal-plans";
import { calculateCartNutrition, calculateItemNutrition, calculateMealPlanNutrition, formatNutritionValue } from "@nuede/domain/nutrition";
import { ALLERGENS, DIETITIAN_PHONE, GOALS, MEAL_SLOT_KEYS, MEAL_SLOTS } from "@nuede/validation/meal-plans";

// Pure storefront rules for fixed meal plans (approved 2 November 2026). No
// React or Supabase. Plans are display data only: the server reloads the plan,
// its meals, its price and its allergens before any order is created.

const slotOrder = new Map(MEAL_SLOT_KEYS.map((key, index) => [key, index]));
const slotLabels = new Map(MEAL_SLOTS.map(({ key, label }) => [key, label]));
const goalLabels = new Map(GOALS.map(({ key, label }) => [key, label]));
const allergenLabels = new Map(ALLERGENS.map(({ key, label }) => [key, label]));

export const PUBLIC_MEAL_PLAN_STATUSES = Object.freeze(["available", "sold_out"]);
export const DIETITIAN_TEL_HREF = `tel:${DIETITIAN_PHONE.replace(/[^+\d]/g, "")}`;

/** Joins labels as readable English: "Dairy", "Dairy and Eggs", "Dairy, Eggs and Fish". */
export function joinLabels(labels = []) {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/** Returns the label of a meal slot key ("Breakfast"). */
export function slotLabel(key) {
  return slotLabels.get(key) || key;
}

/** Returns the label of a goal key, or an empty string for an unknown key. */
export function goalLabel(key) {
  return goalLabels.get(key) || "";
}

/** Returns allergen labels for known keys, in the order given. */
export function allergenLabelList(keys = []) {
  return keys.flatMap((key) => (allergenLabels.has(key) ? [allergenLabels.get(key)] : []));
}

/** Returns unique known keys from `values`, ordered like `allowed`. */
function orderedKnown(values, allowed) {
  const present = new Set(Array.isArray(values) ? values : []);
  return allowed.filter((key) => present.has(key));
}

/**
 * Converts a public `meal_plans` row (with embedded `meal_plan_items`) into the
 * storefront model. Slots are put in breakfast, lunch, dinner, snack order and
 * items in day, then slot order. Unknown slots or malformed items are dropped.
 * Meal Plan v2: there is no plan price here. The old fixed `price_kobo` is
 * deprecated; the price always comes from the server quote.
 */
export function normalizeMealPlanRow(row, imageUrlForPath = () => "") {
  const imagePath = row.image_path || null;
  const items = (row.meal_plan_items || [])
    .filter((item) => Number.isInteger(item?.day_number) && slotOrder.has(item.meal_slot) && item.product_id)
    .map((item) => ({ dayNumber: item.day_number, mealSlot: item.meal_slot, productId: item.product_id, variantId: item.variant_id || null }))
    .sort((left, right) => left.dayNumber - right.dayNumber || slotOrder.get(left.mealSlot) - slotOrder.get(right.mealSlot));
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline || "",
    description: row.description || "",
    imagePath,
    imageUrl: imagePath ? imageUrlForPath(imagePath) : "",
    durationDays: Number(row.duration_days),
    includedSlots: orderedKnown(row.included_slots, MEAL_SLOT_KEYS),
    goalKeys: orderedKnown(row.goal_keys, GOALS.map(({ key }) => key)),
    status: row.status,
    sortOrder: Number(row.sort_order) || 0,
    items,
  };
}

/**
 * Returns why one scheduled meal cannot be ordered right now, or null.
 * `product` comes from the public menu, which already excludes hidden,
 * archived and disabled-category meals, so a missing product is unavailable.
 */
export function mealProblem(product, variant, item) {
  if (!product) return "This meal is no longer on the menu.";
  if (product.isGrouped) {
    if (!item.variantId || !variant) return "This meal option is no longer available.";
    if (!variant.isOrderable) return `${variant.name} is currently unavailable.`;
    return product.menuStatus === "price_pending" || product.status !== "available" ? `${product.name} is currently unavailable.` : null;
  }
  if (item.variantId) return "This meal option is no longer available.";
  return product.isOrderable ? null : `${product.name} is currently unavailable.`;
}

/** Formats a plan's length and slots: "5 days · Breakfast, Lunch, Dinner". */
export function planShapeLabel(plan) {
  const days = `${plan.durationDays} ${plan.durationDays === 1 ? "day" : "days"}`;
  return [days, plan.includedSlots.map(slotLabel).join(", ")].filter(Boolean).join(" · ");
}

/**
 * Joins one normalized plan to the live public menu. The result adds:
 * - `days`: meals grouped by day, each with its product, option, nutrition and problem;
 * - `allergens` (derived, never typed in) and `hasUnconfirmedAllergens`;
 * - `nutrition` from `calculateMealPlanNutrition` (`averageDaily` is per day);
 * - `isComplete`, `mealProblems`, `isOrderable` and `availability`.
 * A plan is orderable only when it is available, fully scheduled and every
 * meal is currently orderable (assumption A11). Meal Plan v2: its price is
 * the server quote's, so a price is no longer part of this check.
 */
export function hydrateMealPlan(plan, products = []) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const meals = plan.items.map((item) => {
    const product = productsById.get(item.productId) || null;
    const variant = item.variantId ? product?.variants?.find(({ id }) => id === item.variantId) || null : null;
    return {
      ...item,
      slotLabel: slotLabel(item.mealSlot),
      product,
      variant,
      name: product?.name || "Unavailable meal",
      variantName: variant?.name || "",
      nutrition: calculateItemNutrition({ product, variant }),
      problem: mealProblem(product, variant, item),
    };
  });

  const days = Array.from({ length: Math.max(0, plan.durationDays || 0) }, (_, index) => {
    const dayNumber = index + 1;
    const dayMeals = meals.filter((meal) => meal.dayNumber === dayNumber);
    return { dayNumber, meals: dayMeals, nutrition: calculateCartNutrition(dayMeals.map((meal) => meal.nutrition)) };
  });

  // Allergens can be derived only from meals still on the public menu. A
  // missing meal already makes the plan unorderable, and it also makes the
  // allergen list incomplete, which is reported as unconfirmed.
  const knownMeals = meals.filter((meal) => meal.product && (!meal.variantId || meal.variant));
  const allergens = derivePlanAllergens(knownMeals, (productId) => productsById.get(productId));
  const hasUnconfirmedAllergens = knownMeals.length !== meals.length
    || knownMeals.some((meal) => !meal.product.allergensConfirmed || (meal.variant && !meal.variant.allergensConfirmed));

  const expectedCount = plan.durationDays * plan.includedSlots.length;
  const filled = new Set(meals.filter((meal) => meal.dayNumber <= plan.durationDays && plan.includedSlots.includes(meal.mealSlot)).map((meal) => `${meal.dayNumber}:${meal.mealSlot}`));
  const isComplete = expectedCount > 0 && filled.size === expectedCount;
  const mealProblems = meals.filter((meal) => meal.problem).map((meal) => ({ dayNumber: meal.dayNumber, mealSlot: meal.mealSlot, message: meal.problem }));
  const isOrderable = plan.status === "available" && isComplete && mealProblems.length === 0;
  const availability = plan.status === "sold_out" ? "sold_out" : isOrderable ? "available" : "unavailable";

  return {
    ...plan,
    days,
    meals,
    allergens,
    hasUnconfirmedAllergens,
    nutrition: calculateMealPlanNutrition({ days: days.map((day) => ({ items: day.meals })), durationDays: Math.max(1, plan.durationDays || 1) }),
    isComplete,
    mealProblems,
    isOrderable,
    availability,
    goalLabels: plan.goalKeys.map(goalLabel).filter(Boolean),
    shapeLabel: planShapeLabel(plan),
  };
}

/** Hydrates every public plan, ordered by `sortOrder` then name. */
export function hydrateMealPlans(plans = [], products = []) {
  return plans
    .filter((plan) => PUBLIC_MEAL_PLAN_STATUSES.includes(plan.status))
    .map((plan) => hydrateMealPlan(plan, products))
    .sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name));
}

/**
 * Applies the allergy guidance rule to the customer's answers. Meal Plan v2:
 * selected allergens are swapped out of the plan (or the plan is blocked),
 * so they never need an acknowledgement. Only "other allergies" free text,
 * which can't be matched automatically (assumption A9), requires the
 * guidance and the acknowledgement tick. Returns the trimmed "other" text
 * and whether guidance is required. `plan` is accepted for call-site
 * compatibility and no longer affects the result.
 */
export function getAllergyGuidance(plan, { otherAllergies = "" } = {}) {
  const other = String(otherAllergies ?? "").trim();
  return Object.freeze({
    otherAllergies: other,
    required: requiresAllergyGuidance({ otherAllergies: other }),
  });
}

/**
 * Recommends a plan for the customer's answers using the shared rule.
 *
 * `resolutions` (Meal Plan v2) is an optional `Map` of plan ID →
 * `{ unresolvedCount, substitutionCount }` from the browser swap preview
 * (`previewPlanSubstitution` + `resolutionSummary`). With it, a plan is
 * blocked only when a slot can't be made safe; its allergens are otherwise
 * swapped out. Ranking: not blocked, goal match, fewer swaps, sort order.
 * Without it (no allergies, or the catalog isn't loaded) the pre-v2 rule
 * applies: never a plan with a declared allergen.
 *
 * Returns `{ recommended, reason, allPlansConflict, allPlansUnresolvable,
 * conflictsById, resolutionById }`, where `reason` is customer-facing text.
 * Pages show the dietitian guidance when `allPlansUnresolvable` (or, with no
 * previews at all, `allPlansConflict`).
 */
export function recommendForAnswers(plans = [], { goal = null, allergies = [], otherAllergies = "" } = {}, resolutions = null) {
  const candidates = resolutions
    ? plans.map((plan) => (resolutions.get(plan.id) ? { ...plan, resolution: resolutions.get(plan.id) } : plan))
    : plans;
  const result = recommendMealPlan(candidates, { goal, allergies });
  const conflictsById = new Map(result.ranked.map((entry) => [entry.plan.id, entry.conflicts]));
  const resolutionById = new Map(candidates.filter((plan) => plan.resolution).map((plan) => [plan.id, plan.resolution]));
  const recommended = result.recommended ? plans.find((plan) => plan.id === result.recommended.plan.id) || null : null;
  let reason = "";
  if (recommended) {
    const goalPart = goal && recommended.goalKeys.includes(goal)
      ? `Matches your goal: ${goalLabel(goal)}`
      : goal ? `Closest safe match for your goal: ${goalLabel(goal)}` : "Our first available plan";
    const swaps = resolutionById.get(recommended.id)?.substitutionCount ?? 0;
    let allergyPart = "No declared allergens";
    if (allergies.length) allergyPart = swaps > 0 ? adjustedForAllergiesText(swaps) : "Contains none of your declared allergens";
    reason = [goalPart, allergyPart, String(otherAllergies).trim() ? "We can't automatically check your other allergies" : ""].filter(Boolean).join(" · ");
  }
  return Object.freeze({
    recommended,
    reason,
    allPlansConflict: result.allPlansConflict,
    allPlansUnresolvable: result.allPlansUnresolvable === true,
    conflictsById,
    resolutionById,
  });
}

/**
 * Returns whether a recommendation result should show the dietitian
 * guidance: with swap previews, when no orderable plan can be made safe
 * (`allPlansUnresolvable`); without any preview, the pre-v2 conflict rule.
 */
export function needsDietitian(result) {
  return result.resolutionById?.size ? result.allPlansUnresolvable : result.allPlansConflict;
}

/** Returns "Adjusted for your allergies (3 meals swapped)". */
export function adjustedForAllergiesText(substitutionCount) {
  return `Adjusted for your allergies (${substitutionCount} ${substitutionCount === 1 ? "meal" : "meals"} swapped)`;
}

/** Parses YYYY-MM-DD into a UTC Date, or null. */
function utcDate(calendarDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(calendarDate ?? ""));
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCDate() === day ? date : null;
}

/**
 * Formats a calendar date for customers, for example "Wed 4 Nov". Dates are
 * calendar values chosen in Africa/Lagos, so they are formatted in UTC to stop
 * the visitor's own time zone from shifting the day.
 */
export function formatPlanDate(calendarDate, options = { weekday: "short", day: "numeric", month: "short" }) {
  const date = utcDate(calendarDate);
  return date ? new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(date) : "";
}

/** Returns a plan's date range ("Wed 4 Nov – Sun 8 Nov"), or "" without a valid start. */
export function formatPlanDateRange(startDate, durationDays) {
  if (!utcDate(startDate) || !Number.isInteger(durationDays) || durationDays < 1) return "";
  return `${formatPlanDate(startDate)} – ${formatPlanDate(planEndDate(startDate, durationDays))}`;
}

/**
 * Returns whether a YYYY-MM-DD start date is a real date inside `range`
 * (`{ min, max }` from `mealPlanStartDateRange`). False without a range.
 */
export function isStartDateInRange(startDate, range) {
  return Boolean(range && utcDate(startDate) && startDate >= range.min && startDate <= range.max);
}

/** Returns the calendar date of a plan day, or null without a valid start. */
export function planDayDate(startDate, dayNumber) {
  return utcDate(startDate) ? planEndDate(startDate, dayNumber) : null;
}

/** Formats calories and protein for one meal or day: "540 kcal · 32g protein". */
export function caloriesAndProtein(nutrition) {
  const calories = formatNutritionValue("calories", nutrition?.calories, { unknownLabel: "" });
  const protein = formatNutritionValue("proteinG", nutrition?.proteinG, { includeLabel: true, unknownLabel: "" });
  const text = [calories, protein].filter(Boolean).join(" · ");
  return text ? `${text}${nutrition?.isComplete ? "" : "*"}` : "Nutrition unavailable";
}
