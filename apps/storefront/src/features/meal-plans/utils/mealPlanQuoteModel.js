import { formatKobo } from "@nuede/domain/currency";
import { formatBasisPointsPercent } from "@nuede/domain/meal-plan-pricing";
import { MEAL_PLAN_QUOTE_SIGNATURE_PATTERN } from "@nuede/validation/meal-plan-quote";
import { ALLERGEN_KEYS, DIETITIAN_PHONE, MEAL_SLOT_KEYS } from "@nuede/validation/meal-plans";

import { allergenLabelList, hydrateMealPlan, joinLabels, slotLabel } from "./mealPlanModel.js";

// Meal Plan v2 (Cycle 10): pure storefront rules for server meal-plan quotes.
// A quote is the customer-safe shape returned by `quote-meal-plan` (and in
// the details of a 409 MEAL_PLAN_QUOTE_CHANGED): the swapped schedule, any
// unresolved slots, the plan's allergens after swaps, and the price
// breakdown. It never contains cost or margin data, and this module only
// copies the keys it knows, so nothing else can reach the page.

export const QUOTE_STATUS = Object.freeze({ loading: "loading", ok: "ok", error: "error" });
// Per-plan error when the response had no usable entry for a plan.
export const QUOTE_MISSING = "MEAL_PLAN_QUOTE_UNAVAILABLE";

const slotOrder = new Map(MEAL_SLOT_KEYS.map((key, index) => [key, index]));
const allergenSet = new Set(ALLERGEN_KEYS);
const allergenOrder = new Map(ALLERGEN_KEYS.map((key, index) => [key, index]));

/** Returns the selected allergens as a stable, canonical query key part. */
export function allergiesKey(allergies = []) {
  return [...new Set(allergies)].filter((key) => allergenSet.has(key))
    .sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right)).join(",");
}

/** Returns a non-negative safe integer, or throws (quotes are integer kobo). */
function kobo(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("A quote amount is not integer kobo.");
  return value;
}

/** Returns a string ID, or throws. */
function id(value) {
  if (typeof value !== "string" || value === "") throw new TypeError("A quote ID is missing.");
  return value;
}

/** Returns a string ID or null. */
function optionalId(value) {
  return value === null || value === undefined ? null : id(value);
}

/** Returns known allergen keys in canonical order, or throws on unknown keys. */
function allergenList(value) {
  if (!Array.isArray(value) || value.some((key) => !allergenSet.has(key))) throw new TypeError("A quote lists an unknown allergen.");
  return Object.freeze([...new Set(value)].sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right)));
}

/** Validates the day and slot of a quote line. */
function daySlot(entry) {
  if (!Number.isSafeInteger(entry?.dayNumber) || entry.dayNumber < 1 || !slotOrder.has(entry.mealSlot)) throw new TypeError("A quote line has an invalid day or slot.");
  return { dayNumber: entry.dayNumber, mealSlot: entry.mealSlot };
}

/** Sorts quote lines by day, then breakfast, lunch, dinner, snack. */
function byDayAndSlot(left, right) {
  return left.dayNumber - right.dayNumber || slotOrder.get(left.mealSlot) - slotOrder.get(right.mealSlot);
}

/**
 * Validates one public quote and returns a frozen copy holding only the known
 * public keys, or null when it is malformed. The breakdown must add up:
 * meals total − discount = plan price.
 */
export function parsePublicQuote(raw) {
  if (!Array.isArray(raw?.schedule) || !Array.isArray(raw?.unresolved)) return null;
  try {
    const quote = {
      id: id(raw.id),
      schedule: raw.schedule.map((entry) => Object.freeze({
        ...daySlot(entry),
        productId: id(entry.productId),
        variantId: optionalId(entry.variantId),
        replaced: entry.replaced ? Object.freeze({ productId: id(entry.replaced.productId), variantId: optionalId(entry.replaced.variantId) }) : null,
        reasonAllergens: allergenList(entry.reasonAllergens ?? []),
      })).sort(byDayAndSlot),
      unresolved: raw.unresolved.map((entry) => {
        if (entry?.reason !== "allergen" && entry?.reason !== "unconfirmed") throw new TypeError("Unknown unresolved reason.");
        return Object.freeze({ ...daySlot(entry), productId: id(entry.productId), variantId: optionalId(entry.variantId), reason: entry.reason, allergens: allergenList(entry.allergens ?? []) });
      }).sort(byDayAndSlot),
      planAllergens: allergenList(raw.planAllergens),
      mealsTotalKobo: kobo(raw.mealsTotalKobo),
      discountKobo: kobo(raw.discountKobo),
      subtotalKobo: kobo(raw.subtotalKobo),
      appliedDiscountBps: raw.appliedDiscountBps,
      quoteSignature: raw.quoteSignature,
    };
    if (!Number.isSafeInteger(quote.appliedDiscountBps) || quote.appliedDiscountBps < 0 || quote.appliedDiscountBps > 10_000) return null;
    if (typeof quote.quoteSignature !== "string" || !MEAL_PLAN_QUOTE_SIGNATURE_PATTERN.test(quote.quoteSignature)) return null;
    if (quote.mealsTotalKobo - quote.discountKobo !== quote.subtotalKobo) return null;
    quote.schedule = Object.freeze(quote.schedule);
    quote.unresolved = Object.freeze(quote.unresolved);
    return Object.freeze(quote);
  } catch {
    return null;
  }
}

/**
 * Converts a `quote-meal-plan` response body into a `Map` of plan ID →
 * `{ status: "ok", quote }` or `{ status: "error", code }`, for every
 * requested ID. A malformed or missing entry becomes an error, never a price.
 */
export function normalizeQuoteResponse(data, requestedIds = []) {
  const entries = new Map();
  for (const entry of Array.isArray(data?.quotes) ? data.quotes : []) {
    if (typeof entry?.id !== "string" || entries.has(entry.id)) continue;
    if (typeof entry.error === "string") {
      entries.set(entry.id, Object.freeze({ status: QUOTE_STATUS.error, code: entry.error }));
      continue;
    }
    const quote = parsePublicQuote(entry);
    entries.set(entry.id, quote ? Object.freeze({ status: QUOTE_STATUS.ok, quote }) : Object.freeze({ status: QUOTE_STATUS.error, code: QUOTE_MISSING }));
  }
  const result = new Map();
  for (const planId of requestedIds) result.set(planId, entries.get(planId) ?? Object.freeze({ status: QUOTE_STATUS.error, code: QUOTE_MISSING }));
  return result;
}

/**
 * Returns a server quote in the same shape as the browser preview
 * (`substitutePlanMeals`), so both feed the same display code.
 */
export function quoteToSubstitution(quote) {
  return Object.freeze({
    items: quote.schedule,
    unresolved: quote.unresolved,
    substitutionCount: quote.schedule.filter((item) => item.replaced).length,
    planAllergens: quote.planAllergens,
  });
}

/**
 * Builds the plan price card: meals total, the meal-plan discount line
 * (hidden when there is no discount) and the plan price. Values are
 * formatted with `formatKobo`; the percentage is the server's applied
 * basis points, shown with at most two decimals.
 */
export function priceCardModel(quote) {
  const hasDiscount = quote.discountKobo > 0;
  return Object.freeze({
    mealsTotal: formatKobo(quote.mealsTotalKobo),
    showDiscount: hasDiscount,
    discount: hasDiscount ? `−${formatKobo(quote.discountKobo)}` : "",
    discountPercent: hasDiscount ? formatBasisPointsPercent(quote.appliedDiscountBps) : "",
    planPrice: formatKobo(quote.subtotalKobo),
    saving: hasDiscount ? `Save ${formatKobo(quote.discountKobo)}` : "",
  });
}

/** Returns "1 meal swapped" / "3 meals swapped". */
export function mealsSwappedText(count) {
  return `${count} ${count === 1 ? "meal" : "meals"} swapped`;
}

/** Returns "Day 3 breakfast". */
export function slotName({ dayNumber, mealSlot }) {
  return `Day ${dayNumber} ${slotLabel(mealSlot).toLocaleLowerCase("en-GB")}`;
}

/** Lower-cased allergen labels for running text ("dairy", "eggs"). */
function lowerLabels(keys) {
  return allergenLabelList(keys).map((label) => label.toLocaleLowerCase("en-GB"));
}

/**
 * Explains which slots can't be made safe, for example "We can't make Day 3
 * breakfast safe for a dairy allergy." Several slots or allergens are listed;
 * a meal whose allergen information isn't confirmed says so. Returns "" when
 * every slot is resolved. The dietitian contact is added by the caller.
 */
export function unresolvedMessage(unresolved = []) {
  if (!unresolved.length) return "";
  if (unresolved.length === 1) {
    const [slot] = unresolved;
    if (slot.reason === "unconfirmed" || !slot.allergens.length) return `We can't make ${slotName(slot)} safe for your allergies, because its allergen information isn't confirmed yet.`;
    const labels = lowerLabels(slot.allergens);
    return labels.length === 1
      ? `We can't make ${slotName(slot)} safe for a ${labels[0]} allergy.`
      : `We can't make ${slotName(slot)} safe for allergies to ${joinLabels(labels)}.`;
  }
  const parts = unresolved.map((slot) => `${slotName(slot)} (${slot.reason === "unconfirmed" || !slot.allergens.length ? "allergen information not confirmed" : joinLabels(lowerLabels(slot.allergens))})`);
  return `We can't make ${joinLabels(parts)} safe for your allergies.`;
}

/** Full customer text for unresolved slots, including the dietitian's number. */
export function unresolvedMessageWithContact(unresolved = []) {
  const message = unresolvedMessage(unresolved);
  return message ? `${message} Please speak to our dietitian on ${DIETITIAN_PHONE}.` : "";
}

/**
 * Applies a swap result (browser preview or server quote, see
 * `quoteToSubstitution`) to a plan. Returns the plan hydrated against the
 * live menu with the resolved meals, where each meal also carries:
 * - `swap`: `{ replacedName, replacedVariantName, reasonLabels }` when it
 *   replaced a scheduled meal, otherwise null;
 * - `unresolved`: `{ reason, allergenLabels }` when the slot can't be made
 *   safe (it keeps its original meal), otherwise null.
 * The plan also gains `substitutionCount` and `unresolved`. Its `allergens`
 * are derived from the resolved meals, so they are the allergens after swaps.
 */
export function personalizePlan(plan, products = [], substitution = null) {
  if (!substitution) return Object.freeze({ ...plan, substitutionCount: 0, unresolved: Object.freeze([]) });
  const productsById = new Map(products.map((product) => [product.id, product]));
  const byKey = new Map(substitution.items.map((item) => [`${item.dayNumber}:${item.mealSlot}`, item]));
  const unresolvedByKey = new Map(substitution.unresolved.map((slot) => [`${slot.dayNumber}:${slot.mealSlot}`, slot]));
  const items = substitution.items.map(({ dayNumber, mealSlot, productId, variantId }) => ({ dayNumber, mealSlot, productId, variantId: variantId ?? null }));
  const hydrated = hydrateMealPlan({ ...plan, items }, products);

  /** Adds the swap and unresolved annotations to one hydrated meal. */
  function annotate(meal) {
    const key = `${meal.dayNumber}:${meal.mealSlot}`;
    const item = byKey.get(key);
    const unresolved = unresolvedByKey.get(key);
    let swap = null;
    if (item?.replaced) {
      const original = productsById.get(item.replaced.productId) || null;
      const originalVariant = item.replaced.variantId ? original?.variants?.find((variant) => variant.id === item.replaced.variantId) || null : null;
      swap = Object.freeze({
        replacedName: original?.name || "a scheduled meal",
        replacedVariantName: originalVariant?.name || "",
        reasonLabels: Object.freeze(allergenLabelList(item.reasonAllergens)),
      });
    }
    return Object.freeze({
      ...meal,
      swap,
      unresolved: unresolved ? Object.freeze({ reason: unresolved.reason, allergenLabels: Object.freeze(allergenLabelList(unresolved.allergens)) }) : null,
    });
  }

  const meals = hydrated.meals.map(annotate);
  const mealsByKey = new Map(meals.map((meal) => [`${meal.dayNumber}:${meal.mealSlot}`, meal]));
  return Object.freeze({
    ...hydrated,
    meals,
    days: hydrated.days.map((day) => ({ ...day, meals: day.meals.map((meal) => mealsByKey.get(`${meal.dayNumber}:${meal.mealSlot}`)) })),
    substitutionCount: substitution.substitutionCount,
    unresolved: substitution.unresolved,
  });
}

/**
 * Compares the quote the customer last confirmed with a new one. Returns the
 * old and new plan price and every slot whose meal changed, each with the
 * meal (`productId`, `variantId`) before and after. `previous` may be null
 * when only the signature of the earlier quote is known.
 */
export function diffMealPlanQuotes(previous, next) {
  const before = new Map((previous?.schedule ?? []).map((item) => [`${item.dayNumber}:${item.mealSlot}`, item]));
  const changedSlots = previous
    ? next.schedule.filter((item) => {
      const old = before.get(`${item.dayNumber}:${item.mealSlot}`);
      return !old || old.productId !== item.productId || old.variantId !== item.variantId;
    }).map((item) => {
      const old = before.get(`${item.dayNumber}:${item.mealSlot}`) || null;
      return Object.freeze({ dayNumber: item.dayNumber, mealSlot: item.mealSlot, before: old ? { productId: old.productId, variantId: old.variantId } : null, after: { productId: item.productId, variantId: item.variantId } });
    })
    : [];
  return Object.freeze({
    previousSubtotalKobo: previous ? previous.subtotalKobo : null,
    nextSubtotalKobo: next.subtotalKobo,
    priceChanged: previous ? previous.subtotalKobo !== next.subtotalKobo : null,
    changedSlots: Object.freeze(changedSlots),
  });
}

/** Returns a meal's display name ("Build a Bowl – Beans") from the public menu. */
function mealDisplayName(productsById, meal) {
  if (!meal) return "No meal";
  const product = productsById.get(meal.productId);
  const variant = meal.variantId ? product?.variants?.find((option) => option.id === meal.variantId) : null;
  return [product?.name || "A meal no longer on the menu", variant?.name].filter(Boolean).join(" – ");
}

/**
 * Turns `diffMealPlanQuotes(...).changedSlots` into customer lines such as
 * `{ slot: "Day 2 lunch", before: "Creamy Chicken", after: "Chicken Salad Bowl" }`.
 */
export function describeQuoteChange(change, products = []) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  return (change?.changedSlots ?? []).map((slot) => Object.freeze({
    key: `${slot.dayNumber}:${slot.mealSlot}`,
    slot: slotName(slot),
    before: slot.before ? mealDisplayName(productsById, slot.before) : "",
    after: mealDisplayName(productsById, slot.after),
  }));
}

/** Returns "Replaces Creamy Chicken · contains dairy" for a swapped meal. */
export function swapLine(swap) {
  const replaced = [swap.replacedName, swap.replacedVariantName].filter(Boolean).join(" – ");
  const reason = swap.reasonLabels.length
    ? `contains ${joinLabels(swap.reasonLabels.map((label) => label.toLocaleLowerCase("en-GB")))}`
    : "allergen information not confirmed";
  return `Replaces ${replaced} · ${reason}`;
}

/** Returns the text shown under a slot that can't be made safe. */
export function unresolvedLine(unresolved) {
  return unresolved.reason === "unconfirmed" || !unresolved.allergenLabels.length
    ? "Can't be made safe: allergen information isn't confirmed"
    : `Can't be made safe: contains ${joinLabels(unresolved.allergenLabels.map((label) => label.toLocaleLowerCase("en-GB")))}`;
}
