import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

import { groupedProductFormSchema, productFormSchema, variantFormSchema } from "@nuede/validation/catalog";
import { mealPlanAdminFormSchema } from "@nuede/validation/meal-plans";
import {
  catalogErrorMessage,
  countUnconfirmedAllergenMeals,
  filterProducts,
  groupedProductFormToRecord,
  hasUnconfirmedAllergens,
  productFormToRecord,
  productToFormValues,
  toggleAllergen,
  variantFormToRecord,
  variantToFormValues,
} from "../apps/admin/src/features/catalog/utils/catalogUtils.js";
import {
  buildCatalogLookup,
  buildScheduleGrid,
  copyDayOneToEveryDay,
  createScheduleDraft,
  detailsFormToRecord,
  draftItems,
  getPublishReadiness,
  initialVariantId,
  isDraftChanged,
  mealChoiceGroups,
  mealOrderabilityProblem,
  mealPlanErrorMessage,
  missingOptionProblems,
  normalizePlan,
  planAllergens,
  planNutrition,
  planStatusActions,
  planToDetailsFormValues,
  previewRecommendation,
  publishedPlanWarnings,
  reshapeDraft,
  scheduleCompletion,
  setDraftCell,
} from "../apps/admin/src/features/meal-plans/utils/mealPlanAdminModel.js";
import { customerGoalLabel, orderAllergySummary } from "../apps/admin/src/features/orders/utils/orderUtils.js";

// Fixed meal plans, Cycle 4: admin allergen tagging, plan builder, orders.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

const ids = Object.freeze({
  oats: "41000000-0000-4000-8000-000000000001",
  soup: "41000000-0000-4000-8000-000000000002",
  bowl: "41000000-0000-4000-8000-000000000003",
  rice: "41000000-0000-4000-8000-000000000004",
  yam: "41000000-0000-4000-8000-000000000005",
  lean: "42000000-0000-4000-8000-000000000001",
  build: "42000000-0000-4000-8000-000000000002",
});

/** Returns admin catalog rows: a confirmed dairy breakfast, a soup and a grouped bowl. */
function products(overrides = {}) {
  return [
    { id: ids.oats, name: "Oat Bowl", product_type: "standard", status: "available", price_kobo: 300000, calories: 400, protein_g: 20, carbohydrates_g: 60, fat_g: 10, allergens: ["dairy"], allergens_confirmed: true, category: { id: "c1", name: "Breakfast", is_enabled: true }, product_variants: [], ...overrides.oats },
    { id: ids.soup, name: "Pepper Soup", product_type: "standard", status: "available", price_kobo: 500000, calories: "600.5", protein_g: "40", carbohydrates_g: null, fat_g: null, allergens: ["fish"], allergens_confirmed: true, category: { id: "c2", name: "Mains", is_enabled: true }, product_variants: [], ...overrides.soup },
    {
      id: ids.bowl, name: "Build a Bowl", product_type: "grouped", status: "available", price_kobo: null, calories: null, protein_g: null, carbohydrates_g: null, fat_g: null, allergens: ["gluten"], allergens_confirmed: true, default_variant_id: null, category: { id: "c2", name: "Mains", is_enabled: true },
      product_variants: [
        { id: ids.rice, product_id: ids.bowl, name: "Rice", status: "available", price_kobo: 450000, calories: 700, protein_g: 35, carbohydrates_g: 80, fat_g: 20, allergens: ["egg"], allergens_confirmed: true, ...overrides.rice },
        { id: ids.yam, product_id: ids.bowl, name: "Yam", status: "available", price_kobo: 450000, calories: 650, protein_g: 30, carbohydrates_g: 85, fat_g: 15, allergens: [], allergens_confirmed: true },
      ],
      ...overrides.bowl,
    },
  ];
}

/** Returns a database plan row: 2 days of breakfast + dinner, fully scheduled and priced. */
function planRow({ items, ...overrides } = {}) {
  return {
    id: ids.lean, slug: "nuede-lean", name: "Nuede Lean", tagline: "", description: "", image_path: null,
    price_kobo: 2_500_000, duration_days: 2, included_slots: ["dinner", "breakfast"], goal_keys: ["lose_weight"],
    status: "hidden", sort_order: 10,
    meal_plan_items: items ?? [
      { day_number: 1, meal_slot: "breakfast", product_id: ids.oats, variant_id: null },
      { day_number: 1, meal_slot: "dinner", product_id: ids.bowl, variant_id: ids.rice },
      { day_number: 2, meal_slot: "breakfast", product_id: ids.oats, variant_id: null },
      { day_number: 2, meal_slot: "dinner", product_id: ids.soup, variant_id: null },
    ],
    ...overrides,
  };
}

const setup = (productOverrides, planOverrides) => {
  const row = planRow(planOverrides);
  return { plan: normalizePlan(row), catalog: buildCatalogLookup(products(productOverrides), [row]) };
};

test("schedule grid follows slot order, skips out-of-shape items and totals each day", () => {
  const { plan, catalog } = setup(undefined, { items: [
    ...planRow().meal_plan_items,
    { day_number: 3, meal_slot: "breakfast", product_id: ids.oats, variant_id: null },
    { day_number: 1, meal_slot: "snack", product_id: ids.oats, variant_id: null },
  ] });
  assert.deepEqual(plan.includedSlots, ["breakfast", "dinner"]);
  const grid = buildScheduleGrid(plan, catalog);
  assert.equal(grid.length, 2);
  assert.deepEqual(grid[0].cells.map((cell) => cell.mealSlot), ["breakfast", "dinner"]);
  assert.equal(grid[0].cells[1].meal.name, "Build a Bowl");
  assert.equal(grid[0].cells[1].meal.variantName, "Rice");
  assert.equal(grid[0].nutrition.calories, 1100, "grouped meals use the option's nutrition");
  assert.equal(grid[1].nutrition.calories, 1000.5, "database numerics arrive as text and are converted");
  assert.deepEqual(scheduleCompletion(plan), { filled: 4, expected: 4, complete: true });
});

test("derived allergens are the union of meals and named options", () => {
  const { plan, catalog } = setup();
  assert.deepEqual(planAllergens(plan, catalog), ["dairy", "egg", "fish", "gluten"]);
  const yam = setup(undefined, { items: [{ day_number: 1, meal_slot: "dinner", product_id: ids.bowl, variant_id: ids.yam }] });
  assert.deepEqual(planAllergens(yam.plan, yam.catalog), ["gluten"], "the option's own allergens only count when it is chosen");
});

test("nutrition averages divide by the full plan length, keeping missing values partial", () => {
  const { plan, catalog } = setup();
  const { averageDaily, perDay } = planNutrition(plan, catalog);
  assert.equal(averageDaily.calories, (400 + 700 + 400 + 600.5) / 2);
  assert.equal(averageDaily.proteinG, (20 + 35 + 20 + 40) / 2);
  assert.equal(averageDaily.status, "partial", "the soup has no carbohydrate or fat values");
  assert.equal(perDay.length, 2);
  const empty = setup(undefined, { items: [] });
  assert.equal(planNutrition(empty.plan, empty.catalog).averageDaily.status, "unavailable");
});

test("a priced, complete, orderable and confirmed plan is ready to publish", () => {
  const { plan, catalog } = setup();
  const readiness = getPublishReadiness(plan, catalog);
  assert.deepEqual(readiness.reasons, []);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.guardReady, true);
  assert.deepEqual(planStatusActions(plan, readiness).map(({ label, disabled }) => [label, disabled]), [["Publish", false], ["Mark sold out", false]]);
});

// Meal Plan v2 (Cycle 11): a plan has no price of its own, so the old
// "Set a price before publishing this plan." reason is gone; meal prices are
// covered by the "Set a price for every meal…" reason (Cycle 11 tests).
test("readiness lists every reason: schedule, unorderable meals, unconfirmed allergens", () => {
  const { plan, catalog } = setup(
    { soup: { status: "sold_out" }, rice: { allergens_confirmed: false } },
    { price_kobo: null, items: planRow().meal_plan_items.slice(0, 3).concat({ day_number: 2, meal_slot: "dinner", product_id: ids.soup, variant_id: null }).slice(1) },
  );
  const readiness = getPublishReadiness(plan, catalog);
  assert.equal(readiness.ready, false);
  assert.deepEqual(readiness.reasons, [
    "Fill every meal before publishing: 3 of 4 filled.",
    "Pepper Soup is not currently orderable (Sold out) on day 2 dinner.",
    "Confirm the allergen information for Build a Bowl (Rice) on the Menu page.",
  ]);
  const actions = planStatusActions(plan, readiness);
  assert.equal(actions.find(({ action }) => action === "publish").disabled, true);
  assert.equal(actions.find(({ action }) => action === "sold_out").disabled, true);
});

test("the database-guard subset ignores orderability, so a published plan can still be marked sold out", () => {
  const { plan, catalog } = setup({ soup: { status: "hidden" } }, { status: "available" });
  const readiness = getPublishReadiness(plan, catalog);
  assert.equal(readiness.ready, false);
  assert.equal(readiness.guardReady, true);
  assert.deepEqual(planStatusActions(plan, readiness).map(({ label, disabled }) => [label, disabled]), [["Mark sold out", false], ["Hide", false]]);
  assert.deepEqual(publishedPlanWarnings(plan, catalog), [
    "Pepper Soup is not currently orderable (Hidden) on day 2 dinner. Customers cannot order this plan until it is fixed.",
  ]);
  assert.deepEqual(publishedPlanWarnings({ ...plan, status: "hidden" }, catalog), [], "hidden plans show publish reasons instead");
});

test("orderability covers categories, statuses, prices and grouped options", () => {
  const [oats, , bowl] = products();
  assert.equal(mealOrderabilityProblem(null, null), "No longer on the menu");
  assert.equal(mealOrderabilityProblem({ ...oats, category: { is_enabled: false } }, null), "Category disabled");
  for (const [status, label] of [["hidden", "Hidden"], ["archived", "Archived"], ["sold_out", "Sold out"], ["price_pending", "Price pending"], ["unavailable", "Unavailable"]]) {
    assert.equal(mealOrderabilityProblem({ ...oats, status }, null), label);
  }
  assert.equal(mealOrderabilityProblem({ ...oats, price_kobo: null }, null), "No price");
  assert.equal(mealOrderabilityProblem(bowl, null, null), "No option chosen");
  assert.equal(mealOrderabilityProblem(bowl, null, ids.rice), "Option no longer exists");
  assert.equal(mealOrderabilityProblem(bowl, { ...bowl.product_variants[0], status: "sold_out" }), "Option sold out");
  assert.equal(mealOrderabilityProblem(bowl, { ...bowl.product_variants[0], price_kobo: null }), "Option has no price");
  assert.equal(mealOrderabilityProblem(bowl, bowl.product_variants[0]), null);
});

test("schedule drafts copy day 1, reshape without losing cells and save only in-shape items", () => {
  const { plan, catalog } = setup();
  const initial = createScheduleDraft(plan);
  assert.equal(isDraftChanged(initial, initial), false);
  const copied = copyDayOneToEveryDay(initial);
  assert.deepEqual(draftItems(copied).filter(({ dayNumber }) => dayNumber === 2).map(({ productId }) => productId), [ids.oats, ids.bowl]);
  assert.equal(isDraftChanged(initial, copied), true);

  const shorter = reshapeDraft(initial, { durationDays: 1, includedSlots: ["breakfast"] });
  assert.deepEqual(draftItems(shorter).map(({ dayNumber, mealSlot }) => `${dayNumber}:${mealSlot}`), ["1:breakfast"]);
  const restored = reshapeDraft(shorter, { durationDays: 2, includedSlots: ["dinner", "breakfast"] });
  assert.equal(draftItems(restored).length, 4, "cells outside the shape are kept until saved");
  assert.equal(reshapeDraft(initial, { durationDays: 40 }).durationDays, 14);

  const cleared = setDraftCell(initial, 1, "dinner", null);
  assert.equal(scheduleCompletion({ ...cleared, items: draftItems(cleared) }).filled, 3);
  const noOption = setDraftCell(initial, 1, "dinner", { productId: ids.bowl, variantId: null });
  assert.deepEqual(missingOptionProblems(draftItems(noOption), catalog), ["Choose an option for Build a Bowl on day 1 dinner."]);
});

test("meal choices group by category, hide archived meals unless scheduled and preselect a sole or default option", () => {
  const rows = products({ soup: { status: "archived" } });
  assert.deepEqual(mealChoiceGroups(rows).map(({ name, meals }) => [name, meals.map(({ name: meal }) => meal)]), [["Breakfast", ["Oat Bowl"]], ["Mains", ["Build a Bowl"]]]);
  assert.ok(mealChoiceGroups(rows, [ids.soup])[1].meals.some(({ id }) => id === ids.soup));
  const [, , bowl] = rows;
  assert.equal(initialVariantId(bowl), null, "two options and no default: the admin must choose");
  assert.equal(initialVariantId({ ...bowl, default_variant_id: ids.yam }), ids.yam);
  assert.equal(initialVariantId({ ...bowl, product_variants: [bowl.product_variants[0]] }), ids.rice);
});

// Meal Plan v2 (Cycle 11): the details form has no price; the deprecated
// meal_plans.price_kobo column is never read into the form or written.
test("details form keeps the slug read-only data and writes only editable columns", () => {
  const values = planToDetailsFormValues(planRow({ price_kobo: 4_550_050, goal_keys: ["eat_better", "lose_weight"] }));
  assert.equal("priceNgn" in values, false);
  assert.deepEqual(values.goalKeys, ["lose_weight", "eat_better"]);
  const parsed = mealPlanAdminFormSchema.parse({ ...values, name: " Nuede Lean " });
  assert.deepEqual(detailsFormToRecord(parsed), { name: "Nuede Lean", tagline: "", description: "", goal_keys: ["lose_weight", "eat_better"] });
  assert.equal(mealPlanAdminFormSchema.safeParse({ ...values, status: "available" }).success, true, "a visible plan needs no price");
});

test("recommendation preview never recommends a conflicting or unready plan", () => {
  const leanRow = planRow();
  const buildRow = planRow({ id: ids.build, slug: "nuede-build", name: "Nuede Build", goal_keys: ["build_muscle"], sort_order: 20, items: [
    { day_number: 1, meal_slot: "breakfast", product_id: ids.oats, variant_id: null },
    { day_number: 1, meal_slot: "dinner", product_id: ids.bowl, variant_id: ids.yam },
    { day_number: 2, meal_slot: "breakfast", product_id: ids.oats, variant_id: null },
    { day_number: 2, meal_slot: "dinner", product_id: ids.bowl, variant_id: ids.yam },
  ] });
  const catalog = buildCatalogLookup(products(), [leanRow, buildRow]);
  const plans = [leanRow, buildRow].map(normalizePlan);

  const goalMatch = previewRecommendation(plans, catalog, { goal: "build_muscle", allergies: [] });
  assert.equal(goalMatch.recommended.plan.name, "Nuede Build");
  assert.equal(goalMatch.reason, "Matches the goal: Build muscle · No declared allergens");

  const fishAllergy = previewRecommendation(plans, catalog, { goal: "lose_weight", allergies: ["fish"] });
  assert.equal(fishAllergy.recommended.plan.name, "Nuede Build", "Lean contains fish, so the safe plan wins");
  assert.match(fishAllergy.reason, /^No ready, allergy-safe plan matches Lose weight/);
  assert.equal(fishAllergy.ranked.find(({ plan }) => plan.name === "Nuede Lean").excludedReason, "Contains a declared allergen");

  const allConflict = previewRecommendation(plans, catalog, { goal: null, allergies: ["dairy"] });
  assert.equal(allConflict.recommended, null);
  assert.equal(allConflict.allPlansConflict, true);

  const hiddenOnly = previewRecommendation(plans, catalog, { goal: "build_muscle", includeHidden: false });
  assert.equal(hiddenOnly.recommended, null);
  assert.deepEqual(hiddenOnly.ranked.map(({ excludedReason }) => excludedReason), ["Hidden", "Hidden"]);

  // Meal Plan v2 (Cycle 11): plans have no price of their own, so an
  // incomplete schedule is what makes this plan unready.
  const unready = previewRecommendation([normalizePlan({ ...buildRow, meal_plan_items: buildRow.meal_plan_items.slice(1) }), plans[0]], catalog, { goal: "build_muscle" });
  assert.equal(unready.recommended.plan.name, "Nuede Lean");
  assert.equal(unready.ranked.find(({ plan }) => plan.name === "Nuede Build").excludedReason, "Not ready to publish");
});

test("meal-plan save errors show the database's admin copy", () => {
  assert.equal(mealPlanErrorMessage({ code: "23514", message: "Fill every meal before publishing: 14 of 15 filled." }), "Fill every meal before publishing: 14 of 15 filled.");
  assert.equal(mealPlanErrorMessage({ code: "42501", message: "Active administrator access is required." }), "Your session is not authorized to change meal plans.");
  assert.equal(mealPlanErrorMessage(new Error("Failed to fetch")), "The network request failed. Check your connection and try again.");
});

test("catalog allergen fields map to columns in canonical order and default to unconfirmed", () => {
  assert.deepEqual(toggleAllergen(["fish"], "dairy", true), ["dairy", "fish"]);
  assert.deepEqual(toggleAllergen(["dairy", "fish"], "dairy", false), ["fish"]);

  const standard = { name: "Oat Bowl", slug: "", categoryId: "41000000-0000-4000-8000-000000000099", description: "", priceNgn: "3000", calories: "", protein: "", carbohydrates: "", fat: "", availability: "available", visibility: "shown" };
  assert.equal(productFormSchema.parse(standard).allergensConfirmed, false);
  const record = productFormToRecord(productFormSchema.parse({ ...standard, allergens: ["fish", "dairy"], allergensConfirmed: true }));
  assert.deepEqual([record.allergens, record.allergens_confirmed], [["dairy", "fish"], true]);
  const groupedValues = { name: "Bowl", slug: "", categoryId: "41000000-0000-4000-8000-000000000099", description: "", availability: "unavailable", visibility: "hidden", selectionMode: "required", defaultVariantId: "" };
  assert.equal(groupedProductFormSchema.parse(groupedValues).allergensConfirmed, false);
  const grouped = groupedProductFormToRecord({ name: "Bowl", slug: "", categoryId: "x", description: "", availability: "unavailable", visibility: "hidden", selectionMode: "required", defaultVariantId: "", allergens: ["gluten"], allergensConfirmed: false });
  assert.deepEqual([grouped.allergens, grouped.allergens_confirmed], [["gluten"], false]);
  const variant = variantFormSchema.parse({ name: "Rice", description: "", priceNgn: "4500", calories: "", protein: "", carbohydrates: "", fat: "", availability: "available", visibility: "shown", sortOrder: "10", allergens: ["egg"], allergensConfirmed: true });
  assert.deepEqual([variantFormToRecord(variant).allergens, variantFormToRecord(variant).allergens_confirmed], [["egg"], true]);

  assert.deepEqual([productToFormValues({ allergens: ["fish", "dairy"], allergens_confirmed: true }).allergens, productToFormValues(null).allergensConfirmed], [["dairy", "fish"], false]);
  assert.equal(variantToFormValues({ allergens_confirmed: true }).allergensConfirmed, true);
});

test("the menu flags meals whose own or option allergens are unconfirmed", () => {
  const rows = products({ rice: { allergens_confirmed: false } });
  assert.equal(hasUnconfirmedAllergens(rows[0]), false);
  assert.equal(hasUnconfirmedAllergens(rows[2]), true, "one unconfirmed option flags the grouped meal");
  const withArchived = [...rows, { ...rows[0], id: "archived", status: "archived", allergens_confirmed: false }];
  assert.equal(countUnconfirmedAllergenMeals(withArchived), 1, "archived meals are not counted");
  const named = rows.map((row) => ({ ...row, product_type: row.product_type }));
  assert.deepEqual(filterProducts(named, { allergens: "unconfirmed" }).map(({ name }) => name), ["Build a Bowl"]);
  assert.deepEqual(filterProducts(named, { allergens: "confirmed" }).map(({ name }) => name), ["Oat Bowl", "Pepper Soup"]);
  assert.equal(filterProducts(named, {}).length, 3);
});

test("deleting a meal used in a plan explains the meal-plan reference", () => {
  const message = "This meal is used in a meal plan. Remove it from the plan first.";
  assert.equal(catalogErrorMessage({ code: "23001", message: "update or delete on table \"products\" violates RESTRICT setting of foreign key constraint \"meal_plan_items_product_fk\"" }), message);
  assert.equal(catalogErrorMessage({ code: "23503", message: "x", details: "Key is still referenced from table \"meal_plan_items\"." }), message);
  assert.equal(catalogErrorMessage({ code: "23503", message: "x", details: "Key is still referenced from table \"order_items\"." }), "This change is blocked because related catalog records still reference it.");
});

test("order allergy summary lists labels, other text and unknown keys for the kitchen", () => {
  assert.deepEqual(orderAllergySummary({ customer_allergies: ["egg", "peanut"], customer_allergies_other: "  Kiwi  " }), { labels: ["Groundnuts / peanuts", "Eggs"], other: "Kiwi", hasAllergies: true });
  assert.deepEqual(orderAllergySummary({ customer_allergies: [], customer_allergies_other: "   " }), { labels: [], other: null, hasAllergies: false });
  assert.deepEqual(orderAllergySummary({ customer_allergies: ["lupin"] }).labels, ["lupin"]);
  assert.equal(customerGoalLabel("build_muscle"), "Build muscle");
  assert.equal(customerGoalLabel(null), null);
});

test("admin screens wire allergen tagging, the plan builder and order allergies", async () => {
  const allergenFields = await read("apps/admin/src/features/catalog/components/AllergenFields.jsx");
  assert.match(allergenFields, /Leave all allergens unticked only if this meal contains none of them\./);
  assert.match(allergenFields, /Allergen information confirmed for this meal/);
  assert.match(allergenFields, /toggleAllergen\(allergens, key, event\.target\.checked\), allergensConfirmed: false/, "changing an allergen clears the confirmation");
  for (const editor of ["ProductEditorDialog", "GroupedProductEditorDialog", "VariantEditorDialog"]) {
    assert.match(await read(`apps/admin/src/features/catalog/components/${editor}.jsx`), /<AllergenFields /, editor);
  }
  const catalogApi = await read("apps/admin/src/features/catalog/api/catalogApi.js");
  assert.equal(catalogApi.match(/allergens,allergens_confirmed/g).length, 2, "variant selects include both columns");
  assert.match(catalogApi, /"allergens", "allergens_confirmed"/);
  assert.match(await read("apps/admin/src/features/catalog/api/imageApi.js"), /"meal-plan": "meal-plans"/);
  assert.match(await read("apps/admin/src/pages/MenuPage.jsx"), /label="Allergens to confirm"/);

  const api = await read("apps/admin/src/features/meal-plans/api/mealPlansApi.js");
  assert.match(api, /rpc\("save_meal_plan_schedule"/);
  assert.match(api, /entityType: "meal-plan"/);
  const detailsWrite = api.slice(api.indexOf("export async function updateMealPlanDetails"), api.indexOf("export async function updateMealPlanStatus"));
  assert.ok(detailsWrite.includes(".update({ ...record, image_path: imagePath })"), "details write only the mapped record and image");
  const scheduleDialog = await read("apps/admin/src/features/meal-plans/components/MealPlanScheduleDialog.jsx");
  assert.match(scheduleDialog, /Copy day 1 to every day/);
  assert.match(scheduleDialog, /You have unsaved changes/);
  assert.match(scheduleDialog, /size="wide"/);
  const card = await read("apps/admin/src/features/meal-plans/components/MealPlanCard.jsx");
  assert.match(card, /Before publishing/);
  assert.doesNotMatch(card, /delete/i, "plans are hidden, never deleted");
  assert.match(await read("apps/admin/src/features/meal-plans/components/RecommendationPreview.jsx"), /previewRecommendation\(/);

  const ordersApi = await read("apps/admin/src/features/orders/api/ordersApi.js");
  for (const column of ["meal_plan_name", "customer_goal", "customer_allergies", "customer_allergies_other", "allergy_acknowledged"]) assert.match(ordersApi, new RegExp(column));
  const detailPage = await read("apps/admin/src/pages/OrderDetailPage.jsx");
  assert.ok(detailPage.indexOf("<OrderAllergyPanel") < detailPage.indexOf("<OrderStatusBadge"), "the allergy panel comes first");
  const sections = await read("apps/admin/src/features/orders/components/OrderDetailSections.jsx");
  assert.match(sections, /None declared/);
  assert.match(sections, /"Customer goal"/);
  assert.match(await read("apps/admin/src/features/orders/components/OrdersList.jsx"), /order\.has_allergies \? <StatusBadge tone="danger">Allergies<\/StatusBadge>/);
  assert.match(await read("apps/admin/src/pages/AnalyticsPage.jsx"), /<MealPlanSalesTable rows=\{data\.meal_plan_sales\} \/>/);
});

test("Cycle 4 admin work stays out of the storefront", async () => {
  // Cycle 5 replaced the storefront "Coming soon" state; the storefront must
  // still never import admin meal-plan code.
  const checkout = await read("apps/storefront/src/pages/CheckoutPage.jsx");
  assert.doesNotMatch(checkout, /mealPlanAdminModel|apps\/admin/);
});

test("list_admin_orders migration adds plan name and allergy flag with guards intact (PGlite)", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema private;
    create function private.is_active_admin() returns boolean language sql stable as $$
      select current_setting('nuede_test.active_admin', true) = 'true';
    $$;
    create table public.orders (
      id uuid primary key, order_reference text, customer_name text, customer_phone text, total_kobo bigint,
      payment_status text, payment_method text, fulfilment_status text, order_type text,
      created_at timestamptz, updated_at timestamptz default now(), meal_plan_name text,
      customer_allergies text[] not null default '{}', customer_allergies_other text
    );
    create table public.payments (id uuid primary key, order_id uuid, provider_reference text, created_at timestamptz default now());
  `);
  const original = await read("supabase/migrations/20260903000400_enable_admin_order_management.sql");
  await db.exec(original.slice(original.indexOf("create or replace function public.list_admin_orders"), original.indexOf("create or replace function private.can_transition_fulfilment_status")));
  await db.exec(await read("supabase/migrations/20261103000300_admin_orders_meal_plan_fields.sql"));

  await db.exec(`insert into public.orders (id, order_reference, customer_name, customer_phone, total_kobo, payment_status, payment_method, fulfilment_status, order_type, created_at, meal_plan_name, customer_allergies, customer_allergies_other) values
    ('43000000-0000-4000-8000-000000000001', 'NUE-C4-PLAN', 'Ada', '0800', 100, 'unpaid', 'whatsapp', 'pending', 'meal_plan', '2026-12-01T10:00:00Z', 'Nuede Lean', '{dairy}', null),
    ('43000000-0000-4000-8000-000000000002', 'NUE-C4-OTHER', 'Bola', '0801', 100, 'paid', 'paystack', 'pending', 'cart', '2026-12-01T11:00:00Z', null, '{}', 'Kiwi'),
    ('43000000-0000-4000-8000-000000000003', 'NUE-C4-NONE', 'Chi', '0802', 100, 'paid', 'paystack', 'pending', 'cart', '2026-12-01T12:00:00Z', null, '{}', '   ');
    insert into public.payments (id, order_id, provider_reference) values ('44000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002', 'PSK-REF-1');`);

  await db.exec("set nuede_test.active_admin = 'false'");
  await assert.rejects(db.query("select * from public.list_admin_orders()"), /ADMIN_ACCESS_REQUIRED/);
  await db.exec("set nuede_test.active_admin = 'true'");
  const rows = (await db.query("select order_reference, meal_plan_name, has_allergies, provider_reference, total_count::int from public.list_admin_orders()")).rows;
  assert.deepEqual(rows, [
    { order_reference: "NUE-C4-NONE", meal_plan_name: null, has_allergies: false, provider_reference: null, total_count: 3 },
    { order_reference: "NUE-C4-OTHER", meal_plan_name: null, has_allergies: true, provider_reference: "PSK-REF-1", total_count: 3 },
    { order_reference: "NUE-C4-PLAN", meal_plan_name: "Nuede Lean", has_allergies: true, provider_reference: null, total_count: 3 },
  ]);
  assert.deepEqual((await db.query("select order_reference from public.list_admin_orders(p_order_type => 'meal_plan')")).rows, [{ order_reference: "NUE-C4-PLAN" }]);
  assert.deepEqual((await db.query("select order_reference from public.list_admin_orders(p_search => 'PSK-REF')")).rows, [{ order_reference: "NUE-C4-OTHER" }], "provider-reference search still works");
  assert.equal((await db.query("select count(*)::int as n from public.list_admin_orders(p_page_size => 2)")).rows[0].n, 2);
  await assert.rejects(db.query("select * from public.list_admin_orders(p_created_from => '2026-12-02', p_created_to => '2026-12-01')"), /INVALID_ORDER_DATE_RANGE/);
  const grants = (await db.query(`select
    has_function_privilege('anon', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE') as anon_exec,
    has_function_privilege('authenticated', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE') as auth_exec,
    (select prosecdef from pg_proc where proname = 'list_admin_orders') as definer`)).rows[0];
  assert.deepEqual(grants, { anon_exec: false, auth_exec: true, definer: true });
});
