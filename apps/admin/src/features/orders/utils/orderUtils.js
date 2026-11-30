import { formatBasisPointsPercent, marginBasisPoints, MEAL_PLAN_PRICING_FLAGS } from "@nuede/domain/meal-plan-pricing";
import { humanizeOrderValue } from "@nuede/domain/orders";
import { ALLERGEN_KEYS, ALLERGENS, GOALS } from "@nuede/validation/meal-plans";

import { marginLabel, pricingFlagMessages } from "../../meal-plans/utils/mealPlanPricingCopy.js";

const allergenLabels = new Map(ALLERGENS.map(({ key, label }) => [key, label]));
const goalLabels = new Map(GOALS.map(({ key, label }) => [key, label]));

export const orderFilterDefaults = Object.freeze({
  search: "",
  fulfilmentStatus: "",
  paymentStatus: "",
  paymentMethod: "",
  orderType: "",
  dateFrom: "",
  dateTo: "",
});

const paymentTones = { paid: "success", pending: "warning", unpaid: "warning", failed: "danger", refunded: "neutral" };
const fulfilmentTones = { pending: "warning", confirmed: "neutral", preparing: "warning", ready: "success", out_for_delivery: "success", delivered: "success", cancelled: "danger" };

/** Chooses the visual badge tone for a payment or fulfilment status. */
export function orderStatusTone(type, value) {
  return (type === "payment" ? paymentTones[value] : fulfilmentTones[value]) || "neutral";
}

/** Translates known order API failures to safe operational guidance. */
export function orderErrorMessage(error, fallback = "Orders are temporarily unavailable. Please try again.") {
  const message = String(error?.message || "");
  if (/PAYMENT_MANAGEMENT_ACCESS_REQUIRED/i.test(message)) return "Only an active owner or administrator can confirm WhatsApp payments.";
  if (/WHATSAPP_ORDER_REQUIRED/i.test(message)) return "Only WhatsApp orders can be marked as paid manually.";
  if (/INVALID_WHATSAPP_PAYMENT_TRANSITION/i.test(message)) return "This payment can no longer be marked as paid. The latest order state has been loaded.";
  if (/OWNER_ACCESS_REQUIRED/i.test(message)) return "Only an active owner can permanently delete orders.";
  if (/PAID_ORDER_DELETE_FORBIDDEN/i.test(message)) return "Paid or refunded orders can't be deleted because they are financial records. Cancel the order instead.";
  if (/PAYMENT_IN_PROGRESS_DELETE_FORBIDDEN/i.test(message)) return "This order has a Paystack payment that the customer may still complete. You can delete it 24 hours after it was placed.";
  if (/ORDER_DELETE_CONFIRMATION_MISMATCH/i.test(message)) return "The confirmation must exactly match the order reference.";
  if (/ADMIN_ACCESS_REQUIRED|permission denied|42501/i.test(message)) return "Your session is not authorized to access order operations.";
  if (/INVALID_FULFILMENT_TRANSITION/i.test(message)) return "This order changed or that fulfilment step is no longer valid. The latest order state has been loaded.";
  if (/ORDER_NOT_FOUND/i.test(message)) return "This order is no longer available.";
  if (/Failed to fetch|network/i.test(message)) return "The network request failed. Check your connection and try again.";
  return fallback;
}

/** Formats an order timestamp in the business locale and timezone. */
export function formatOrderDate(value, options = {}) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: options.dateOnly ? "medium" : "medium",
    ...(options.dateOnly ? {} : { timeStyle: "short" }),
  }).format(date);
}

/** Formats a nullable nutrition value with its display unit. */
export function formatNutritionValue(value, unit) {
  return value === null || value === undefined ? "Unknown" : `${Number(value).toLocaleString("en-NG", { maximumFractionDigits: 2 })}${unit}`;
}

/** Converts stored order enum values to human-readable labels. */
export function orderValueLabel(value) {
  return humanizeOrderValue(value);
}

/**
 * Returns the customer's declared allergy answers for the kitchen: allergen
 * labels in the shared order, the trimmed "Other" text (or null) and whether
 * anything was declared at all.
 */
export function orderAllergySummary(order) {
  const declared = new Set(order?.customer_allergies || []);
  const labels = ALLERGEN_KEYS.filter((key) => declared.has(key)).map((key) => allergenLabels.get(key));
  // Keep keys the app does not know yet visible rather than hiding them.
  const unknown = [...declared].filter((key) => !allergenLabels.has(key));
  const other = String(order?.customer_allergies_other || "").trim() || null;
  const allLabels = [...labels, ...unknown];
  return { labels: allLabels, other, hasAllergies: allLabels.length > 0 || other !== null };
}

/** Returns the label of a stored customer goal key, or null when none was chosen. */
export function customerGoalLabel(key) {
  return key ? goalLabels.get(key) || humanizeOrderValue(key) : null;
}

/** Returns allergen labels in the shared order, keeping unknown keys visible. */
function allergenLabelList(keys = []) {
  const present = new Set(Array.isArray(keys) ? keys : []);
  const known = ALLERGEN_KEYS.filter((key) => present.has(key)).map((key) => allergenLabels.get(key));
  return [...known, ...[...present].filter((key) => !allergenLabels.has(key))];
}

/** Reads a stored non-negative integer (bigint may arrive as a digit string), or null. */
function storedInteger(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * Meal Plan v2: describes an allergy swap on an order line for the kitchen,
 * e.g. "Swapped from Creamy Chicken · Dairy". A swap forced by unconfirmed
 * allergen information names no allergen. Returns null for lines that were
 * not swapped, including every line of an order placed before v2.
 */
export function orderItemSwap(item) {
  const replacedName = String(item?.replaced_product_name || "").trim();
  if (!replacedName) return null;
  const replacedLabel = item.replaced_variant_name ? `${replacedName} (${item.replaced_variant_name})` : replacedName;
  const allergens = allergenLabelList(item.substitution_allergens);
  const reason = allergens.length ? allergens.join(", ") : "allergen information not confirmed";
  return Object.freeze({ replacedLabel, allergens: Object.freeze(allergens), text: `Swapped from ${replacedLabel} · ${reason}` });
}

/** Returns whether an order list row is a meal-plan order with at least one allergy swap. */
export function hasAllergySwaps(order) {
  return order?.order_type === "meal_plan" && (storedInteger(order.meal_plan_substitution_count) ?? 0) > 0;
}

/**
 * Meal Plan v2: the stored price breakdown of a meal-plan order (meals total,
 * plan discount with its %, subtotal, delivery, total) plus the internal cost
 * total, margin at the customer price and pricing flags. Returns null for cart
 * orders and for meal-plan orders placed before v2 (no snapshot), so those
 * render exactly as before. Admin-only.
 */
export function orderMealPlanPricing(order) {
  if (order?.order_type !== "meal_plan") return null;
  const mealsTotalKobo = storedInteger(order.meal_plan_meals_total_kobo);
  if (mealsTotalKobo === null) return null;
  const discountKobo = storedInteger(order.meal_plan_discount_kobo) ?? 0;
  const discountBps = storedInteger(order.meal_plan_discount_bps_applied) ?? 0;
  const subtotalKobo = storedInteger(order.subtotal_kobo);
  const costTotalKobo = storedInteger(order.meal_plan_cost_total_kobo);
  const flags = MEAL_PLAN_PRICING_FLAGS.filter((flag) => (order.meal_plan_pricing_flags || []).includes(flag));
  const marginBps = costTotalKobo === null || subtotalKobo === null ? null : marginBasisPoints(subtotalKobo, costTotalKobo);
  return Object.freeze({
    mealsTotalKobo,
    discountKobo,
    discountBps,
    discountLabel: formatBasisPointsPercent(discountBps),
    subtotalKobo,
    deliveryFeeKobo: storedInteger(order.delivery_fee_kobo),
    totalKobo: storedInteger(order.total_kobo),
    substitutionCount: storedInteger(order.meal_plan_substitution_count) ?? 0,
    internal: Object.freeze({
      costTotalKobo,
      marginBps,
      marginLabel: marginLabel(marginBps, { costKnown: costTotalKobo !== null }),
      flags: Object.freeze(flags),
      warnings: pricingFlagMessages(flags, { appliedDiscountBps: discountBps, context: "order" }),
    }),
  });
}

/** Calculates the number of list pages for a total and page size. */
export function pageCount(total, pageSize) {
  return Math.max(1, Math.ceil(total / pageSize));
}
