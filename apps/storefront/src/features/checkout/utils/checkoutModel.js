import { checkoutSubmissionSchema } from "@nuede/validation/checkout";

export const CHECKOUT_SOURCE = Object.freeze({ cart: "cart", mealPlan: "meal-plan" });
export const PAYMENT_METHODS = Object.freeze([
  Object.freeze({ id: "paystack", label: "Pay with Paystack", description: "Continue to Paystack to pay securely. We'll confirm your payment when you return." }),
  Object.freeze({ id: "whatsapp", label: "Continue on WhatsApp", description: "We'll save your order, then open WhatsApp so you can continue with our team." }),
]);

/** Accepts only the supported checkout-source query-string values. */
export function parseCheckoutSource(value) {
  return Object.values(CHECKOUT_SOURCE).includes(value) ? value : null;
}

/** Converts database integer-kobo values to safe client numbers. */
function asSafeKobo(value) {
  const numeric = typeof value === "string" ? Number(value) : value;
  if (!Number.isSafeInteger(numeric) || numeric < 0) throw new TypeError("Delivery fees must be non-negative integer kobo values.");
  return numeric;
}

/** Maps a delivery-zone row to the checkout model and validates its fee. */
export function normalizeDeliveryZone(row) {
  return Object.freeze({
    id: row.id,
    name: row.name,
    feeKobo: asSafeKobo(row.fee_kobo),
    sortOrder: Number(row.sort_order),
  });
}

/** Maps nullable checkout settings to explicit payment-method flags. */
export function normalizeCheckoutSettings(row) {
  return Object.freeze({
    paystackEnabled: row?.paystack_enabled === true,
    whatsappEnabled: row?.whatsapp_enabled === true,
  });
}

/** Returns the payment choices currently enabled by backend settings. */
export function getEnabledPaymentMethods(settings) {
  if (!settings) return [];
  return PAYMENT_METHODS.filter((method) => settings[`${method.id}Enabled`] === true);
}

/**
 * Returns the delivery charge for an order: one zone fee for a basket, or the
 * zone fee for each day of a meal plan (`deliveryDays`). Null when unknown.
 */
export function calculateDeliveryFee(zoneFeeKobo, deliveryDays = 1) {
  if (!Number.isSafeInteger(zoneFeeKobo) || zoneFeeKobo < 0 || !Number.isInteger(deliveryDays) || deliveryDays < 1) return null;
  const feeKobo = zoneFeeKobo * deliveryDays;
  return Number.isSafeInteger(feeKobo) ? feeKobo : null;
}

/** Adds the client-visible subtotal and delivery fee when both remain safe integers. */
export function calculateEstimatedTotal(subtotalKobo, deliveryFeeKobo) {
  // Review totals are intentionally non-authoritative; the Edge Function reloads
  // the delivery fee and catalog prices before creating either kind of order.
  if (!Number.isSafeInteger(subtotalKobo) || subtotalKobo < 0 || !Number.isSafeInteger(deliveryFeeKobo) || deliveryFeeKobo < 0) return null;
  const totalKobo = subtotalKobo + deliveryFeeKobo;
  return Number.isSafeInteger(totalKobo) ? totalKobo : null;
}

/** Copies only the stable catalog identity fields accepted by checkout. */
function copyConfiguration(configuration) {
  return {
    productId: configuration.productId,
    variantId: configuration.variantId,
    addonIds: [...configuration.addonIds],
    quantity: configuration.quantity,
  };
}

/** Copies only the customer's meal-plan quiz answers accepted by checkout. */
function copyPreferences(preferences = {}) {
  return {
    goal: preferences.goal ?? null,
    allergies: [...(preferences.allergies ?? [])],
    otherAllergies: preferences.otherAllergies ?? "",
    allergyAcknowledged: preferences.allergyAcknowledged === true,
  };
}

/**
 * Builds and validates the minimal server checkout contract. Basket orders send
 * configured selections; fixed meal plans send only `mealPlanId`, `startDate`,
 * the customer's `preferences` and the `quoteSignature` of the server quote
 * they confirmed (Meal Plan v2, saved in the meal-plan selection) — the
 * server reloads the plan's meals, swaps and price, and answers 409
 * MEAL_PLAN_QUOTE_CHANGED when they no longer match.
 */
export function buildCheckoutSubmission({ source, customer, deliveryZoneId, paymentMethod, cartItems = [], mealPlanId, startDate, preferences, quoteSignature }) {
  const shared = {
    customer: {
      fullName: customer.fullName.trim(),
      phone: customer.phone.trim(),
      email: customer.email.trim(),
      address: customer.address.trim(),
      landmark: customer.landmark.trim(),
    },
    deliveryZoneId,
    paymentMethod,
  };
  // Only selections, plan identity, answers, and customer-entered delivery
  // details cross the client/server boundary. Prices and meal lists never do.
  const candidate = source === CHECKOUT_SOURCE.cart
    ? { orderType: "cart", ...shared, items: cartItems.map(copyConfiguration) }
    : { orderType: "meal_plan", ...shared, mealPlanId, startDate, preferences: copyPreferences(preferences), quoteSignature };
  return checkoutSubmissionSchema.parse(candidate);
}

const MEAL_SLOT_PATTERN = /^(breakfast|lunch|dinner|snack)$/;

/**
 * Reads the recovery action for a failed meal-plan order (Meal Plan v2):
 * - 409 `MEAL_PLAN_QUOTE_CHANGED` → `{ kind: "quote_changed", quote }`, where
 *   `quote` is the fresh public quote from the error details (or null), so
 *   the page can show what changed and ask the customer to confirm again;
 * - 422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE` → `{ kind: "no_safe_alternative",
 *   unresolved }`, the slots that can't be made safe (day, slot, reason,
 *   allergens), so the page can explain and link back to the plan page;
 * - anything else → null (existing error handling applies).
 */
export function mealPlanOrderErrorAction(error) {
  const details = Array.isArray(error?.details) ? error.details : [];
  if (error?.code === "MEAL_PLAN_QUOTE_CHANGED") {
    const quote = details.find((detail) => detail && typeof detail.quote === "object" && detail.quote !== null)?.quote ?? null;
    return Object.freeze({ kind: "quote_changed", quote });
  }
  if (error?.code === "MEAL_PLAN_NO_SAFE_ALTERNATIVE") {
    const unresolved = details
      .filter((detail) => Number.isSafeInteger(detail?.dayNumber) && detail.dayNumber > 0 && MEAL_SLOT_PATTERN.test(detail?.mealSlot ?? ""))
      .map((detail) => Object.freeze({
        dayNumber: detail.dayNumber,
        mealSlot: detail.mealSlot,
        reason: detail.reason === "unconfirmed" ? "unconfirmed" : "allergen",
        allergens: Object.freeze(Array.isArray(detail.allergens) ? detail.allergens.filter((key) => typeof key === "string") : []),
      }));
    return Object.freeze({ kind: "no_safe_alternative", unresolved: Object.freeze(unresolved) });
  }
  return null;
}

/** Collects every client-side condition that currently blocks checkout submission. */
export function getCheckoutReadiness({ source, sourcePending, sourceError, sourceEmpty, sourceIssues = [], zonesPending, zonesError, zone, settingsPending, settingsError, enabledMethods = [], paymentMethod }) {
  // Readiness is a UX guard, not authorization. The server repeats all mutable
  // catalog, delivery-zone, and payment-method checks at order creation time.
  const issues = [];
  if (!source) issues.push({ code: "invalid_source", message: "Choose whether to check out your basket or meal plan." });
  if (sourcePending) issues.push({ code: "source_loading", message: "Current meal details are still loading." });
  if (sourceError) issues.push({ code: "source_error", message: "Current meal details could not be checked." });
  if (sourceEmpty) issues.push({ code: "empty_source", message: source === CHECKOUT_SOURCE.cart ? "Your basket is empty." : "Choose a meal plan first." });
  issues.push(...sourceIssues);
  if (zonesPending) issues.push({ code: "zones_loading", message: "Delivery areas are still loading." });
  if (zonesError) issues.push({ code: "zones_error", message: "Delivery areas could not be checked." });
  if (!zonesPending && !zonesError && !zone) issues.push({ code: "delivery_zone", message: "Choose an active delivery area." });
  if (settingsPending) issues.push({ code: "settings_loading", message: "Payment options are still loading." });
  if (settingsError) issues.push({ code: "settings_error", message: "Payment options could not be checked." });
  if (!settingsPending && !settingsError && enabledMethods.length === 0) issues.push({ code: "no_payment_methods", message: "Checkout is temporarily unavailable because no payment method is enabled." });
  if (paymentMethod && !enabledMethods.some((method) => method.id === paymentMethod)) issues.push({ code: "disabled_payment_method", message: "That payment method is no longer available. Choose another option." });
  if (!paymentMethod) issues.push({ code: "payment_method", message: "Choose a payment method." });
  return Object.freeze({ ready: issues.length === 0, issues: Object.freeze(issues) });
}
