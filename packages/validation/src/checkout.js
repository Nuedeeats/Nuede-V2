import { z } from "zod";

import { productConfigurationSchema } from "./customization.js";
import { mealPlanPreferencesSchema } from "./mealPlans.js";
import { mealPlanQuoteSignatureSchema } from "./mealPlanQuote.js";
import { calendarDateSchema } from "./dates.js";
import { MAX_CART_LINES } from "./orderLimits.js";

const stableIdSchema = z.string().uuid("Choose a valid option.");
const optionalTrimmed = (maximum) => z.string().trim().max(maximum);

export const paymentMethodSchema = z.enum(["paystack", "whatsapp"]);

export const customerDeliverySchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name.").max(120, "Keep your name under 120 characters."),
  phone: z.string().trim().min(7, "Enter a phone number we can reach.").max(30, "Keep the phone number under 30 characters."),
  email: optionalTrimmed(254).refine((value) => value === "" || z.email().safeParse(value).success, "Enter a valid email address."),
  address: z.string().trim().min(8, "Enter a complete delivery address.").max(500, "Keep the address under 500 characters."),
  landmark: optionalTrimmed(200),
}).strict();

export const checkoutFormSchema = customerDeliverySchema.extend({
  deliveryZoneId: stableIdSchema,
  paymentMethod: paymentMethodSchema,
}).superRefine((value, context) => {
  if (value.paymentMethod === "paystack" && !value.email) {
    context.addIssue({ code: "custom", path: ["email"], message: "Enter an email address to pay securely with Paystack." });
  }
});

export const deliveryZoneAdminFormSchema = z.object({
  feeNgn: z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Enter a non-negative NGN amount with no more than two decimal places."),
});

export const createDeliveryZoneAdminFormSchema = deliveryZoneAdminFormSchema.extend({
  name: z.string().trim().min(1, "Enter a delivery-area name.").max(80, "Use 80 characters or fewer."),
});

export const checkoutSettingsFormSchema = z.object({
  paystackEnabled: z.boolean(),
  whatsappEnabled: z.boolean(),
}).refine((value) => value.paystackEnabled || value.whatsappEnabled, {
  path: ["root"],
  message: "Keep at least one payment method enabled.",
});

// The checkout contract intentionally carries only customer input and stable
// catalog selections. Prices, names, nutrition, availability, and delivery fees
// must be reloaded by the server and cannot be asserted by the browser.
const cartContractSchema = z.object({
  orderType: z.literal("cart"),
  customer: customerDeliverySchema,
  deliveryZoneId: stableIdSchema,
  paymentMethod: paymentMethodSchema,
  items: z.array(productConfigurationSchema)
    .min(1, "The basket must contain at least one item.")
    .max(MAX_CART_LINES, `A basket can hold at most ${MAX_CART_LINES} different meals.`),
}).strict();

// Fixed meal plans (approved 2 November 2026): the browser names a plan, a
// start date and the customer's answers only. The server loads the plan's
// meals, swaps and price itself, so no meal list or price can be sent.
// The start-date window and allergy rules are enforced server-side against
// the current plan, not here. Meal Plan v2 (Cycle 9): `quoteSignature` is the
// signature of the quote the customer was shown (quote-meal-plan). It only
// detects change: the server recomputes everything and answers 409
// MEAL_PLAN_QUOTE_CHANGED, with a fresh quote, when it differs.
const mealPlanContractSchema = z.object({
  orderType: z.literal("meal_plan"),
  customer: customerDeliverySchema,
  deliveryZoneId: stableIdSchema,
  paymentMethod: paymentMethodSchema,
  mealPlanId: stableIdSchema,
  startDate: calendarDateSchema,
  preferences: mealPlanPreferencesSchema,
  quoteSignature: mealPlanQuoteSignatureSchema,
}).strict();

export const checkoutSubmissionSchema = z.discriminatedUnion("orderType", [cartContractSchema, mealPlanContractSchema]).superRefine((value, context) => {
  if (value.paymentMethod === "paystack" && !value.customer.email) {
    context.addIssue({ code: "custom", path: ["customer", "email"], message: "An email address is required for Paystack." });
  }
});
