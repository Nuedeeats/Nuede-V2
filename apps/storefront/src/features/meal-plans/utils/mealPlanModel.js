import {
  derivePlanAllergens,
  findAllergyConflicts,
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

/** Accepts only non-negative, safely representable integer-kobo values. */
function koboOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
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
    priceKobo: koboOrNull(row.price_kobo),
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
 * A plan is orderable only when it is available, priced, fully scheduled and
 * every meal is currently orderable (assumption A11).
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
  const priced = plan.priceKobo !== null;
  const isOrderable = plan.status === "available" && priced && isComplete && mealProblems.length === 0;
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
 * Applies the allergy guidance rule to one plan and the customer's answers.
 * Returns the conflicting allergen keys and labels, the trimmed "other" text,
 * and whether guidance plus an acknowledgement tick is required. Free-text
 * allergies always require guidance (assumption A4).
 */
export function getAllergyGuidance(plan, { allergies = [], otherAllergies = "" } = {}) {
  const conflicts = plan ? findAllergyConflicts(plan.allergens, allergies) : [];
  const other = String(otherAllergies ?? "").trim();
  return Object.freeze({
    conflicts,
    conflictLabels: allergenLabelList(conflicts),
    otherAllergies: other,
    required: requiresAllergyGuidance({ conflicts, otherAllergies: other }),
  });
}

/**
 * Recommends a plan for the customer's answers using the shared rule: never a
 * plan with a declared allergen; then goal match; then lowest sort order.
 * Returns `{ recommended, reason, allPlansConflict, conflictsById }` where
 * `reason` is customer-facing text explaining the match.
 */
export function recommendForAnswers(plans = [], { goal = null, allergies = [], otherAllergies = "" } = {}) {
  const result = recommendMealPlan(plans, { goal, allergies });
  const conflictsById = new Map(result.ranked.map((entry) => [entry.plan.id, entry.conflicts]));
  const recommended = result.recommended ? plans.find((plan) => plan.id === result.recommended.plan.id) || null : null;
  let reason = "";
  if (recommended) {
    const goalPart = goal && recommended.goalKeys.includes(goal)
      ? `Matches your goal: ${goalLabel(goal)}`
      : goal ? `Closest safe match for your goal: ${goalLabel(goal)}` : "Our first available plan";
    const allergyPart = allergies.length ? "Contains none of your declared allergens" : "No declared allergens";
    reason = [goalPart, allergyPart, String(otherAllergies).trim() ? "We can't automatically check your other allergies" : ""].filter(Boolean).join(" · ");
  }
  return Object.freeze({ recommended, reason, allPlansConflict: result.allPlansConflict, conflictsById });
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
