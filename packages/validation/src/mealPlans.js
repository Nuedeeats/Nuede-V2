import { z } from "zod";

import { calendarDateSchema } from "./dates.js";

// Fixed meal plans (approved 2 November 2026). These keys are the single
// source for browser code, Edge Functions, tests and the database checks in
// 20261103000100_create_fixed_meal_plans.sql; keep them in sync.

/** Freezes a list of key/label records so callers cannot mutate shared keys. */
function frozenRecords(records) {
  return Object.freeze(records.map((record) => Object.freeze({ ...record })));
}

export const GOALS = frozenRecords([
  { key: "lose_weight", label: "Lose weight or get leaner", defaultPlanSlug: "nuede-lean" },
  { key: "build_muscle", label: "Build muscle", defaultPlanSlug: "nuede-build" },
  { key: "gain_weight", label: "Gain weight", defaultPlanSlug: "nuede-gain" },
  { key: "maintain_weight", label: "Maintain my weight", defaultPlanSlug: "nuede-balance" },
  { key: "eat_better", label: "Eat better or improve general wellness", defaultPlanSlug: "nuede-nourish" },
]);

export const ALLERGENS = frozenRecords([
  { key: "peanut", label: "Groundnuts / peanuts" },
  { key: "tree_nut", label: "Tree nuts" },
  { key: "dairy", label: "Dairy" },
  { key: "egg", label: "Eggs" },
  { key: "fish", label: "Fish" },
  { key: "shellfish", label: "Shellfish and crayfish" },
  { key: "gluten", label: "Wheat / gluten" },
  { key: "soy", label: "Soy" },
  { key: "sesame", label: "Sesame" },
]);

// Always displayed and scheduled in this order.
export const MEAL_SLOTS = frozenRecords([
  { key: "breakfast", label: "Breakfast" },
  { key: "lunch", label: "Lunch" },
  { key: "dinner", label: "Dinner" },
  { key: "snack", label: "Snack" },
]);

export const GOAL_KEYS = Object.freeze(GOALS.map(({ key }) => key));
export const ALLERGEN_KEYS = Object.freeze(ALLERGENS.map(({ key }) => key));
export const MEAL_SLOT_KEYS = Object.freeze(MEAL_SLOTS.map(({ key }) => key));
export const MEAL_PLAN_STATUSES = Object.freeze(["available", "sold_out", "hidden"]);

export const MEAL_PLAN_MIN_DAYS = 1;
export const MEAL_PLAN_MAX_DAYS = 14;
export const OTHER_ALLERGIES_MAX_LENGTH = 300;
export const DIETITIAN_PHONE = "+234 907 601 0745";

// Same format as products.slug and meal_plans_slug_format. Not imported from
// catalog.js because catalog.js imports this module's allergen schema.
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidSchema = z.string().uuid("Select a valid catalog record.");

/** Adds a custom issue for every repeated value in a key list. */
function rejectDuplicates(values, context, message) {
  if (new Set(values).size !== values.length) {
    context.addIssue({ code: "custom", message });
  }
}

export const goalKeySchema = z.enum(GOAL_KEYS, { message: "Choose one of the listed goals." });
export const allergenKeySchema = z.enum(ALLERGEN_KEYS, { message: "Choose one of the listed allergens." });
export const mealSlotKeySchema = z.enum(MEAL_SLOT_KEYS, { message: "Choose breakfast, lunch, dinner or snack." });

export const allergenListSchema = z.array(allergenKeySchema).max(ALLERGEN_KEYS.length)
  .superRefine((values, context) => rejectDuplicates(values, context, "Each allergen can be selected once."));

// The slots a meal may be swapped into (products.meal_slots, Meal Plan v2).
// Empty means the meal is never used as a replacement.
export const mealSlotListSchema = z.array(mealSlotKeySchema).max(MEAL_SLOT_KEYS.length)
  .superRefine((values, context) => rejectDuplicates(values, context, "Each meal slot can be selected once."));

export const otherAllergiesSchema = z.string().trim()
  .max(OTHER_ALLERGIES_MAX_LENGTH, `Use ${OTHER_ALLERGIES_MAX_LENGTH} characters or fewer.`);

// The customer's quiz answers. Only answers travel to the server; the server
// recomputes conflicts from the plan's current meals.
export const mealPlanPreferencesSchema = z.object({
  goal: goalKeySchema.nullable(),
  allergies: allergenListSchema,
  otherAllergies: otherAllergiesSchema,
  allergyAcknowledged: z.boolean(),
}).strict();

const goalKeyListSchema = z.array(goalKeySchema).max(GOAL_KEYS.length)
  .superRefine((values, context) => rejectDuplicates(values, context, "Each goal can be selected once."));

export const includedSlotsSchema = z.array(mealSlotKeySchema).min(1, "Include at least one meal slot.")
  .max(MEAL_SLOT_KEYS.length)
  .superRefine((values, context) => rejectDuplicates(values, context, "Each meal slot can be included once."));

export const mealPlanDurationSchema = z.coerce.number().int("Use a whole number of days.")
  .min(MEAL_PLAN_MIN_DAYS, `Use at least ${MEAL_PLAN_MIN_DAYS} day.`)
  .max(MEAL_PLAN_MAX_DAYS, `Use no more than ${MEAL_PLAN_MAX_DAYS} days.`);

export const mealPlanSlugSchema = z.string().trim().min(1, "Enter a URL slug.").max(120, "Use 120 characters or fewer.")
  .refine((value) => slugPattern.test(value), "Use lowercase letters, numbers, and single hyphens only.");

// Meal Plan v2 (Cycle 11): a plan has no fixed price. Its price is calculated
// from its meals and the meal-plan pricing settings, so the form has no price
// field; the deprecated meal_plans.price_kobo column is never written. The
// database publish guard requires a full schedule, a price on every scheduled
// meal and confirmed allergens.
export const mealPlanAdminFormSchema = z.object({
  name: z.string().trim().min(1, "Enter a plan name.").max(120, "Use 120 characters or fewer."),
  slug: mealPlanSlugSchema,
  tagline: z.string().trim().max(120, "Use 120 characters or fewer."),
  description: z.string().trim().max(1_000, "Use 1,000 characters or fewer."),
  durationDays: mealPlanDurationSchema,
  includedSlots: includedSlotsSchema,
  goalKeys: goalKeyListSchema,
  status: z.enum(MEAL_PLAN_STATUSES),
});

export const mealPlanScheduleItemSchema = z.object({
  dayNumber: z.number().int().min(1).max(MEAL_PLAN_MAX_DAYS),
  mealSlot: mealSlotKeySchema,
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
}).strict();

// A schedule may be a partial draft; completeness is a publish rule, not a
// save rule. Every item must still fit the plan's length and slots.
export const mealPlanScheduleSchema = z.object({
  durationDays: mealPlanDurationSchema,
  includedSlots: includedSlotsSchema,
  items: z.array(mealPlanScheduleItemSchema).max(MEAL_PLAN_MAX_DAYS * MEAL_SLOT_KEYS.length),
}).strict().superRefine((schedule, context) => {
  const seen = new Set();
  schedule.items.forEach((item, index) => {
    if (item.dayNumber > schedule.durationDays) {
      context.addIssue({ code: "custom", path: ["items", index, "dayNumber"], message: `Day ${item.dayNumber} is outside this ${schedule.durationDays}-day plan.` });
    }
    if (!schedule.includedSlots.includes(item.mealSlot)) {
      context.addIssue({ code: "custom", path: ["items", index, "mealSlot"], message: `This plan does not include ${item.mealSlot}.` });
    }
    const key = `${item.dayNumber}:${item.mealSlot}`;
    if (seen.has(key)) {
      context.addIssue({ code: "custom", path: ["items", index], message: `Day ${item.dayNumber} already has a ${item.mealSlot}.` });
    }
    seen.add(key);
  });
});

// The storefront's saved plan choice and quiz answers (browser storage only).
// Validated on every read because browser storage is untrusted. This is
// version 1 (before Meal Plan v2). The storefront now writes version 2
// (`mealPlanSelectionStorageV2Schema` in mealPlanQuote.js, which adds the
// quote signature) and reads version 1 only to migrate it.
export const mealPlanSelectionStorageSchema = z.object({
  version: z.literal(1),
  mealPlanId: uuidSchema.nullable(),
  startDate: calendarDateSchema.nullable(),
  ...mealPlanPreferencesSchema.shape,
}).strict();
