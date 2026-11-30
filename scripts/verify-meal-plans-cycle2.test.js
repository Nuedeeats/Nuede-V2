import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  derivePlanAllergens,
  expandPlanSchedule,
  findAllergyConflicts,
  planEndDate,
  recommendMealPlan,
  requiresAllergyGuidance,
} from "@nuede/domain/meal-plans";
import { groupedProductFormSchema, productFormSchema, variantFormSchema } from "@nuede/validation/catalog";
import {
  ALLERGEN_KEYS,
  ALLERGENS,
  GOAL_KEYS,
  GOALS,
  MEAL_SLOT_KEYS,
  MEAL_SLOTS,
  allergenListSchema,
  mealPlanAdminFormSchema,
  mealPlanPreferencesSchema,
  mealPlanScheduleSchema,
  otherAllergiesSchema,
} from "@nuede/validation/meal-plans";

const ids = {
  dairyMeal: "14100000-0000-4000-8000-000000000001",
  plainMeal: "14100000-0000-4000-8000-000000000002",
  groupedMeal: "14100000-0000-4000-8000-000000000003",
  eggOption: "14200000-0000-4000-8000-000000000001",
  fishOption: "14200000-0000-4000-8000-000000000002",
};

const catalog = new Map([
  [ids.dairyMeal, { allergens: ["dairy"], variants: [] }],
  [ids.plainMeal, { allergens: [], variants: [] }],
  [ids.groupedMeal, { allergens: ["gluten"], variants: [
    { id: ids.eggOption, allergens: ["egg"] },
    { id: ids.fishOption, allergens: ["fish", "gluten"] },
  ] }],
]);

/** Builds a plan record in the shape recommendMealPlan expects. */
function plan(slug, { goalKeys = [], allergens = [], sortOrder = 10, status = "available", ...rest } = {}) {
  return { id: slug, slug, goalKeys, allergens, sortOrder, status, ...rest };
}

test("shared keys match the client's goals, allergens and slot order", () => {
  assert.deepEqual(GOAL_KEYS, ["lose_weight", "build_muscle", "gain_weight", "maintain_weight", "eat_better"]);
  assert.deepEqual(GOALS.map(({ defaultPlanSlug }) => defaultPlanSlug), ["nuede-lean", "nuede-build", "nuede-gain", "nuede-balance", "nuede-nourish"]);
  assert.deepEqual(ALLERGEN_KEYS, ["peanut", "tree_nut", "dairy", "egg", "fish", "shellfish", "gluten", "soy", "sesame"]);
  assert.equal(ALLERGENS.find(({ key }) => key === "shellfish").label, "Shellfish and crayfish");
  assert.deepEqual(MEAL_SLOT_KEYS, ["breakfast", "lunch", "dinner", "snack"]);
  assert.ok(Object.isFrozen(GOALS) && Object.isFrozen(GOALS[0]) && Object.isFrozen(MEAL_SLOTS));
});

test("database checks use exactly the shared keys", async () => {
  const sql = await readFile(new URL("../supabase/migrations/20261103000100_create_fixed_meal_plans.sql", import.meta.url), "utf8");
  assert.ok(sql.includes(`array[${ALLERGEN_KEYS.map((key) => `'${key}'`).join(", ")}]`));
  assert.ok(sql.includes(`array[${GOAL_KEYS.map((key) => `'${key}'`).join(", ")}]`));
  assert.ok(sql.includes(`array[${MEAL_SLOT_KEYS.map((key) => `'${key}'`).join(", ")}]`));
  for (const goal of GOALS) {
    assert.match(sql, new RegExp(`'${goal.defaultPlanSlug}', '[^']+',\\s+'[^']+',\\s+'\\{${goal.key}\\}', 'hidden', null, 5, '\\{breakfast,lunch,dinner\\}'`));
  }
});

test("preferences validate goal, unique allergens, other text and acknowledgement", () => {
  const valid = { goal: "build_muscle", allergies: ["dairy", "egg"], otherAllergies: "  Kiwi  ", allergyAcknowledged: true };
  assert.deepEqual(mealPlanPreferencesSchema.parse(valid), { ...valid, otherAllergies: "Kiwi" });
  assert.equal(mealPlanPreferencesSchema.safeParse({ ...valid, goal: null }).success, true);
  assert.equal(mealPlanPreferencesSchema.safeParse({ ...valid, goal: "get_rich" }).success, false);
  assert.equal(mealPlanPreferencesSchema.safeParse({ ...valid, allergies: ["dairy", "dairy"] }).success, false);
  assert.equal(mealPlanPreferencesSchema.safeParse({ ...valid, allergies: ["milk"] }).success, false);
  assert.equal(mealPlanPreferencesSchema.safeParse({ ...valid, priceKobo: 1 }).success, false, "strict: no extra fields");
  assert.equal(otherAllergiesSchema.safeParse("x".repeat(300)).success, true);
  assert.equal(otherAllergiesSchema.safeParse("x".repeat(301)).success, false);
  assert.equal(allergenListSchema.safeParse([]).success, true);
});

// Meal Plan v2 (Cycle 11): plans have no admin-set price any more; the price
// is calculated from the meals, so the form validates without one.
test("admin plan form validates plan details without a price", () => {
  const form = {
    name: "Nuede Lean", slug: "nuede-lean", tagline: "", description: "Lean meals.",
    durationDays: "5", includedSlots: ["breakfast", "lunch", "dinner"], goalKeys: ["lose_weight"], status: "hidden",
  };
  assert.equal(mealPlanAdminFormSchema.parse(form).durationDays, 5);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, status: "available" }).success, true);
  assert.equal("priceNgn" in mealPlanAdminFormSchema.parse({ ...form, priceNgn: "45000" }), false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, durationDays: "15" }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, durationDays: "0" }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, includedSlots: [] }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, includedSlots: ["lunch", "lunch"] }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, goalKeys: ["get_rich"] }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, slug: "Nuede Lean" }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, tagline: "x".repeat(121) }).success, false);
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...form, description: "x".repeat(1001) }).success, false);
});

test("schedule schema checks items against length and slots, with no duplicates", () => {
  const schedule = {
    durationDays: 2,
    includedSlots: ["lunch", "dinner"],
    items: [
      { dayNumber: 1, mealSlot: "lunch", productId: ids.dairyMeal, variantId: null },
      { dayNumber: 2, mealSlot: "dinner", productId: ids.groupedMeal, variantId: ids.eggOption },
    ],
  };
  assert.equal(mealPlanScheduleSchema.safeParse(schedule).success, true, "a partial draft is allowed");
  const outside = mealPlanScheduleSchema.safeParse({ ...schedule, items: [{ ...schedule.items[0], dayNumber: 3 }] });
  assert.equal(outside.success, false);
  assert.match(outside.error.issues[0].message, /outside this 2-day plan/);
  assert.equal(mealPlanScheduleSchema.safeParse({ ...schedule, items: [{ ...schedule.items[0], mealSlot: "breakfast" }] }).success, false);
  assert.equal(mealPlanScheduleSchema.safeParse({ ...schedule, items: [schedule.items[0], { ...schedule.items[0], productId: ids.plainMeal }] }).success, false);
  assert.equal(mealPlanScheduleSchema.safeParse({ ...schedule, items: [{ ...schedule.items[0], priceKobo: 1 }] }).success, false);
});

test("catalog forms accept an optional, validated allergen list", () => {
  const product = {
    name: "Meal", slug: "", categoryId: ids.dairyMeal, description: "", priceNgn: "1000", calories: "", protein: "",
    carbohydrates: "", fat: "", availability: "available", visibility: "shown",
  };
  assert.deepEqual(productFormSchema.parse(product).allergens, []);
  assert.deepEqual(productFormSchema.parse({ ...product, allergens: ["dairy", "egg"] }).allergens, ["dairy", "egg"]);
  assert.equal(productFormSchema.safeParse({ ...product, allergens: ["dairy", "dairy"] }).success, false);
  assert.equal(productFormSchema.safeParse({ ...product, allergens: ["milk"] }).success, false);
  const grouped = {
    name: "Group", slug: "", categoryId: ids.dairyMeal, description: "", availability: "available",
    visibility: "shown", selectionMode: "required", defaultVariantId: "",
  };
  assert.deepEqual(groupedProductFormSchema.parse(grouped).allergens, []);
  assert.equal(groupedProductFormSchema.safeParse({ ...grouped, allergens: ["nuts"] }).success, false);
  const variant = {
    name: "Option", description: "", priceNgn: "1000", calories: "", protein: "", carbohydrates: "", fat: "",
    availability: "available", visibility: "shown", sortOrder: "10",
  };
  assert.deepEqual(variantFormSchema.parse({ ...variant, allergens: ["fish"] }).allergens, ["fish"]);
  assert.equal(variantFormSchema.safeParse({ ...variant, allergens: ["fish", "fish"] }).success, false);
});

test("plan allergens are the union of meal and named-option allergens", () => {
  const items = [
    { productId: ids.dairyMeal, variantId: null },
    { productId: ids.groupedMeal, variantId: ids.eggOption },
    { productId: ids.plainMeal, variantId: null },
  ];
  assert.deepEqual([...derivePlanAllergens(items, catalog)], ["dairy", "egg", "gluten"]);
  assert.deepEqual([...derivePlanAllergens([{ productId: ids.groupedMeal, variantId: ids.fishOption }], catalog)], ["fish", "gluten"]);
  assert.deepEqual([...derivePlanAllergens([{ productId: ids.plainMeal, variantId: null }], (id) => catalog.get(id))], []);
  assert.throws(() => derivePlanAllergens([{ productId: "missing", variantId: null }], catalog), RangeError);
  assert.throws(() => derivePlanAllergens([{ productId: ids.dairyMeal, variantId: ids.eggOption }], catalog), RangeError);
});

test("conflicts and guidance follow the allergy guidance rule", () => {
  assert.deepEqual([...findAllergyConflicts(["gluten", "dairy", "egg"], ["egg", "dairy", "soy"])], ["dairy", "egg"]);
  assert.deepEqual([...findAllergyConflicts(["dairy"], [])], []);
  assert.equal(requiresAllergyGuidance({ conflicts: ["dairy"], otherAllergies: "" }), true);
  assert.equal(requiresAllergyGuidance({ conflicts: [], otherAllergies: "" }), false);
  assert.equal(requiresAllergyGuidance({ conflicts: [], otherAllergies: "   " }), false);
  assert.equal(requiresAllergyGuidance({ conflicts: [], otherAllergies: "Kiwi" }), true, "other allergies alone need guidance");
});

test("recommendation matches the goal when the plan is safe", () => {
  const plans = [
    plan("nuede-lean", { goalKeys: ["lose_weight"], sortOrder: 10 }),
    plan("nuede-build", { goalKeys: ["build_muscle"], sortOrder: 20, allergens: ["egg"] }),
  ];
  const result = recommendMealPlan(plans, { goal: "build_muscle", allergies: [] });
  assert.equal(result.recommended.plan.slug, "nuede-build");
  assert.equal(result.recommended.matchesGoal, true);
  assert.equal(result.allPlansConflict, false);
  assert.deepEqual(result.ranked.map(({ plan: { slug } }) => slug), ["nuede-build", "nuede-lean"]);
});

test("recommendation never returns a conflicting plan, even for the goal", () => {
  const plans = [
    plan("nuede-lean", { goalKeys: ["lose_weight"], sortOrder: 10 }),
    plan("nuede-build", { goalKeys: ["build_muscle"], sortOrder: 20, allergens: ["egg", "dairy"] }),
  ];
  const result = recommendMealPlan(plans, { goal: "build_muscle", allergies: ["egg"] });
  assert.equal(result.recommended.plan.slug, "nuede-lean");
  assert.equal(result.recommended.conflicts.length, 0);
  const build = result.ranked.find(({ plan: { slug } }) => slug === "nuede-build");
  assert.deepEqual([...build.conflicts], ["egg"]);
  assert.equal(build.recommendable, false);
  assert.equal(result.ranked.at(-1).plan.slug, "nuede-build", "conflicting plans rank last but stay listed");
});

test("when every orderable plan conflicts there is no recommendation", () => {
  const plans = [
    plan("nuede-lean", { goalKeys: ["lose_weight"], allergens: ["fish"] }),
    plan("nuede-build", { goalKeys: ["build_muscle"], allergens: ["fish", "egg"], sortOrder: 20 }),
    plan("nuede-gain", { goalKeys: ["gain_weight"], sortOrder: 30, status: "sold_out" }),
  ];
  const result = recommendMealPlan(plans, { goal: "lose_weight", allergies: ["fish"] });
  assert.equal(result.recommended, null);
  assert.equal(result.allPlansConflict, true);
  assert.equal(result.ranked.length, 3, "every plan can still be browsed");
  assert.deepEqual(recommendMealPlan([], { goal: null, allergies: [] }), { recommended: null, ranked: [], allPlansConflict: false });
});

test("ties are broken by sort order, and unorderable plans are skipped", () => {
  const plans = [
    plan("third", { goalKeys: ["eat_better"], sortOrder: 30 }),
    plan("first", { goalKeys: ["eat_better"], sortOrder: 10, isOrderable: false }),
    plan("second", { goalKeys: ["eat_better"], sortOrder: 20 }),
  ];
  const result = recommendMealPlan(plans, { goal: "eat_better", allergies: [] });
  assert.deepEqual(result.ranked.map(({ plan: { slug } }) => slug), ["first", "second", "third"]);
  assert.equal(result.recommended.plan.slug, "second");
  assert.equal(recommendMealPlan(plans, { goal: null, allergies: [] }).recommended.plan.slug, "second");
});

test("schedules expand to dated slots across a month end", () => {
  assert.equal(planEndDate("2026-11-29", 5), "2026-12-03");
  assert.equal(planEndDate("2026-12-31", 1), "2026-12-31");
  assert.equal(planEndDate("2028-02-28", 2), "2028-02-29");
  assert.throws(() => planEndDate("2026-11-29", 0), RangeError);
  const expanded = expandPlanSchedule("2026-11-29", [
    { dayNumber: 3, mealSlot: "breakfast", productId: ids.plainMeal, variantId: null },
    { dayNumber: 1, mealSlot: "dinner", productId: ids.dairyMeal },
    { dayNumber: 1, mealSlot: "breakfast", productId: ids.groupedMeal, variantId: ids.eggOption },
    { dayNumber: 2, mealSlot: "snack", productId: ids.plainMeal, variantId: null },
  ]);
  assert.deepEqual(expanded.map(({ scheduledFor, mealSlot }) => `${scheduledFor} ${mealSlot}`), [
    "2026-11-29 breakfast", "2026-11-29 dinner", "2026-11-30 snack", "2026-12-01 breakfast",
  ]);
  assert.equal(expanded[1].variantId, null);
  assert.equal(expanded[0].variantId, ids.eggOption);
  assert.throws(() => expandPlanSchedule("2026-02-30", []), RangeError);
  assert.throws(() => expandPlanSchedule("2026-11-29", [{ dayNumber: 1, mealSlot: "brunch", productId: ids.plainMeal }]), RangeError);
});
