import { formatKobo } from "../../../packages/domain/src/currency.js";
import { ALLERGENS, GOALS } from "../../../packages/validation/src/mealPlans.js";

import { OrderError } from "./order/errors.js";

const SLOT_LABELS = Object.freeze({
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
});

const dateFormatter = new Intl.DateTimeFormat("en-NG", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// "Wed 4 Nov" in the plan header. en-US parts are used because en-GB now
// abbreviates September as "Sept"; the order is assembled explicitly below.
const shortDateFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const GOAL_LABELS = new Map(GOALS.map(({ key, label }) => [key, label]));
const ALLERGEN_LABELS = new Map(ALLERGENS.map(({ key, label }) => [key, label]));

/** Creates a consistently staged failure for WhatsApp handoff generation. */
function handoffFailure(message, cause) {
  return new OrderError("WHATSAPP_HANDOFF_FAILED", message, {
    status: 500,
    stage: "whatsapp_handoff",
    cause,
  });
}

/** Normalizes and validates the configured recipient as an international digit string. */
export function normalizeWhatsappRecipient(value) {
  const compact = typeof value === "string" ? value.trim().replace(/[\s()-]/g, "") : "";
  const digits = compact.startsWith("+") ? compact.slice(1) : compact;
  if (!/^[1-9]\d{7,14}$/.test(digits)) {
    throw new OrderError("WHATSAPP_CONFIGURATION_ERROR", "WhatsApp ordering is temporarily unavailable.", {
      status: 503,
      stage: "whatsapp_configuration",
    });
  }
  return digits;
}

/** Formats the purchased product and optional variant as one readable label. */
function itemLabel(item) {
  return item.variantName ? `${item.productName} — ${item.variantName}` : item.productName;
}

/** Formats quantity and selected add-ons beneath a WhatsApp order line. */
function itemDetails(item, indent = "   ") {
  return [
    `${indent}Quantity: ${item.quantity}`,
    ...(item.addons.length ? [`${indent}Add-ons: ${item.addons.map((addon) => addon.addonName).join(", ")}`] : []),
  ];
}

/** Formats direct-order items as a numbered WhatsApp section. */
function cartLines(order) {
  return [
    "Items",
    ...order.items.flatMap((item, index) => [
      `${index + 1}. ${itemLabel(item)}`,
      ...itemDetails(item),
    ]),
  ];
}

/** Formats a schedule-only date in UTC so its calendar day cannot shift. */
function formatScheduleDate(calendarDate) {
  const date = new Date(`${calendarDate}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw handoffFailure("The saved meal-plan schedule could not be formatted.");
  return dateFormatter.format(date);
}

/** Formats a calendar date as "Wed 4 Nov" in UTC so its day cannot shift. */
function formatShortDate(calendarDate) {
  const date = new Date(`${calendarDate}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw handoffFailure("The saved meal-plan dates could not be formatted.");
  const parts = Object.fromEntries(shortDateFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.weekday} ${parts.day} ${parts.month}`;
}

/** Formats "Meal plan: Nuede Lean · 5 days · Wed 4 Nov – Sun 8 Nov". */
function mealPlanHeading(plan) {
  const length = `${plan.durationDays} ${plan.durationDays === 1 ? "day" : "days"}`;
  const dates = plan.startDate === plan.endDate
    ? formatShortDate(plan.startDate)
    : `${formatShortDate(plan.startDate)} – ${formatShortDate(plan.endDate)}`;
  return `Meal plan: ${plan.name} · ${length} · ${dates}`;
}

/**
 * Formats the clearly marked allergy block for the kitchen: declared allergen
 * labels and the customer's "Other" text, or "None declared", plus whether the
 * customer acknowledged the allergy guidance.
 */
function allergyLines(allergies) {
  if (!allergies || !Array.isArray(allergies.declared)) {
    throw handoffFailure("The saved allergy answers could not be formatted.");
  }
  const declared = allergies.declared.map((key) => ALLERGEN_LABELS.get(key) || key);
  const details = [
    ...(declared.length ? [`Declared: ${declared.join(", ")}`] : []),
    ...(allergies.other ? [`Other: ${allergies.other}`] : []),
  ];
  let acknowledgement = "Not required";
  if (allergies.guidanceRequired) acknowledgement = allergies.acknowledged ? "Yes" : "No";
  return [
    "⚠️ ALLERGIES — PLEASE CHECK",
    ...(details.length ? details : ["None declared"]),
    `Allergy guidance acknowledged: ${acknowledgement}`,
  ];
}

/** Formats a fixed meal plan: plan, goal and allergies first, then dated slot lines. */
function mealPlanLines(order) {
  if (!order.mealPlan || !order.schedule?.days?.length) throw handoffFailure("The saved meal-plan schedule could not be formatted.");
  return [
    mealPlanHeading(order.mealPlan),
    `Goal: ${GOAL_LABELS.get(order.mealPlan.goal) || "Not given"}`,
    "",
    ...allergyLines(order.allergies),
    "",
    "Schedule",
    ...order.schedule.days.flatMap((day) => {
      const slots = Object.entries(day.slots).flatMap(([slot, item]) => item ? [
        `${SLOT_LABELS[slot] || slot}: ${itemLabel(item)}`,
        ...itemDetails(item, "  "),
      ] : []);
      return [formatScheduleDate(day.date), ...(slots.length ? slots : ["No meals selected"])];
    }),
  ];
}

/** Returns " (₦X × N days)" for a meal plan, whose delivery is charged per day; empty for a basket. */
function deliveryBreakdown(order) {
  const days = order.orderType === "meal_plan" ? order.mealPlan?.durationDays : null;
  // The breakdown is informational: if the fee doesn't divide evenly, show only the total.
  if (!Number.isInteger(days) || days < 1 || !Number.isSafeInteger(order.deliveryFeeKobo) || order.deliveryFeeKobo % days !== 0) return "";
  return ` (${formatKobo(order.deliveryFeeKobo / days)} × ${days} ${days === 1 ? "day" : "days"})`;
}

/** Builds the customer-facing WhatsApp message from an authoritative order response. */
export function buildWhatsappMessage(order) {
  try {
    // Build exclusively from the authoritative response/snapshots. The customer
    // cannot substitute display totals or names in the generated handoff.
    const orderLines = order.orderType === "meal_plan" ? mealPlanLines(order) : cartLines(order);
    return [
      `Nuede Order ${order.orderReference}`,
      "",
      ...orderLines,
      "",
      "Delivery",
      `Name: ${order.customer.fullName}`,
      `Phone: ${order.customer.phone}`,
      `Address: ${order.delivery.address}`,
      ...(order.delivery.landmark ? [`Landmark: ${order.delivery.landmark}`] : []),
      `Area: ${order.delivery.zone.name}`,
      "",
      `Subtotal: ${formatKobo(order.subtotalKobo)}`,
      `Delivery fee: ${formatKobo(order.deliveryFeeKobo)}${deliveryBreakdown(order)}`,
      `Total: ${formatKobo(order.totalKobo)}`,
      "Payment status: Unpaid",
    ].join("\n");
  } catch (error) {
    if (error instanceof OrderError) throw error;
    throw handoffFailure("The saved order could not be prepared for WhatsApp.", error);
  }
}

/** Returns the encoded wa.me URL and its readable message for a saved order. */
export function buildWhatsappHandoff(order, recipient) {
  const normalizedRecipient = normalizeWhatsappRecipient(recipient);
  const message = buildWhatsappMessage(order);
  return {
    message,
    url: `https://wa.me/${normalizedRecipient}?text=${encodeURIComponent(message)}`,
  };
}
