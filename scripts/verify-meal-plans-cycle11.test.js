import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

import { mealPlanAdminFormSchema } from "@nuede/validation/meal-plans";
import {
  mealPlanDiscountSummary,
} from "../apps/admin/src/features/analytics/utils/analyticsUtils.js";
import {
  allergenCoverageMatrix,
  buildCatalogLookup,
  detailsFormToRecord,
  getPublishReadiness,
  mealCostMap,
  normalizePlan,
  planAllergyCheck,
  planPricingPreview,
  planToDetailsFormValues,
  pricingAttentionSummary,
  pricingSettingsFromRow,
  toAdminMealCatalog,
} from "../apps/admin/src/features/meal-plans/utils/mealPlanAdminModel.js";
import { marginLabel, MENU_NO_COST_FILTER_PATH, pricingFlagMessages } from "../apps/admin/src/features/meal-plans/utils/mealPlanPricingCopy.js";
import { hasAllergySwaps, orderItemSwap, orderMealPlanPricing } from "../apps/admin/src/features/orders/utils/orderUtils.js";
import { buildMealPlanQuoteContext, quoteMealPlan } from "../supabase/functions/_shared/order/mealPlanQuote.js";

// Meal Plan v2, Cycle 11: admin visibility. Pure admin models are tested
// directly; the admin pricing and swap previews are compared with the real
// server quote path; the migration runs in embedded PostgreSQL (PGlite).

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

const IDS = {
  enabled: "11000000-0000-4000-8000-000000000001",
  disabled: "11000000-0000-4000-8000-000000000002",
  oats: "12000000-0000-4000-8000-000000000001",
  yam: "12000000-0000-4000-8000-000000000002",
  chicken: "12000000-0000-4000-8000-000000000003",
  salad: "12000000-0000-4000-8000-000000000004",
  wrap: "12000000-0000-4000-8000-000000000005",
  bowl: "12000000-0000-4000-8000-000000000006",
  soup: "12000000-0000-4000-8000-000000000007",
  nuts: "12000000-0000-4000-8000-000000000008",
  rice: "13000000-0000-4000-8000-000000000001",
  beans: "13000000-0000-4000-8000-000000000002",
  lean: "14000000-0000-4000-8000-000000000001",
  snack: "14000000-0000-4000-8000-000000000002",
  draft: "14000000-0000-4000-8000-000000000003",
};

const enabled = { id: IDS.enabled, name: "Mains", is_enabled: true };
const disabled = { id: IDS.disabled, name: "Retired", is_enabled: false };

/** An admin catalog row (the `useProducts()` shape). */
function meal(id, name, overrides = {}) {
  return {
    id, name, product_type: "standard", status: "available", price_kobo: 500_000, calories: 600,
    protein_g: 30, carbohydrates_g: 50, fat_g: 20, allergens: [], allergens_confirmed: true,
    meal_slots: [], sort_order: 0, default_variant_id: null, category: enabled, product_variants: [],
    ...overrides,
  };
}

function products(overrides = {}) {
  const rows = [
    meal(IDS.oats, "Oat Bowl", { price_kobo: 300_000, calories: 400, allergens: ["dairy"], meal_slots: ["breakfast"] }),
    meal(IDS.yam, "Yam Porridge", { price_kobo: 350_000, calories: 420, meal_slots: ["breakfast"] }),
    meal(IDS.chicken, "Creamy Chicken", { price_kobo: 600_000, calories: 650, allergens: ["dairy"], meal_slots: ["lunch"] }),
    meal(IDS.salad, "Chicken Salad Bowl", { price_kobo: 550_000, calories: 600, meal_slots: ["lunch"] }),
    meal(IDS.wrap, "Fish Wrap", { price_kobo: 500_000, calories: 600, allergens: ["fish", "gluten"], meal_slots: ["lunch"] }),
    meal(IDS.bowl, "Build a Bowl", {
      product_type: "grouped", price_kobo: null, default_variant_id: IDS.rice, meal_slots: ["dinner"],
      product_variants: [
        { id: IDS.rice, product_id: IDS.bowl, name: "Rice", status: "available", price_kobo: 450_000, calories: 700, allergens: ["egg"], allergens_confirmed: true, sort_order: 10 },
        { id: IDS.beans, product_id: IDS.bowl, name: "Beans", status: "available", price_kobo: 400_000, calories: 650, allergens: [], allergens_confirmed: true, sort_order: 20 },
      ],
    }),
    // Safe and tagged for lunch, but its category is disabled: never a swap.
    meal(IDS.soup, "Pepper Soup", { price_kobo: 100_000, calories: 650, meal_slots: ["lunch"], category: disabled }),
    meal(IDS.nuts, "Nut Mix", { price_kobo: 150_000, calories: 200, allergens: ["peanut", "tree_nut"], meal_slots: ["snack"] }),
  ];
  return rows.map((row) => ({ ...row, ...(overrides[row.id] || {}) }));
}

const costRows = () => [
  { product_id: IDS.oats, variant_id: null, cost_kobo: 150_000 },
  { product_id: IDS.yam, variant_id: null, cost_kobo: 200_000 },
  { product_id: IDS.chicken, variant_id: null, cost_kobo: 300_000 },
  { product_id: IDS.salad, variant_id: null, cost_kobo: 250_000 },
  { product_id: IDS.wrap, variant_id: null, cost_kobo: 250_000 },
  { product_id: null, variant_id: IDS.rice, cost_kobo: 200_000 },
  { product_id: null, variant_id: IDS.beans, cost_kobo: 180_000 },
  { product_id: IDS.nuts, variant_id: null, cost_kobo: 50_000 },
];

const item = (day, slot, productId, variantId = null) => ({ day_number: day, meal_slot: slot, product_id: productId, variant_id: variantId });

function planRow(overrides = {}) {
  return {
    id: IDS.lean, slug: "nuede-lean", name: "Nuede Lean", tagline: "", description: "", image_path: null,
    duration_days: 2, included_slots: ["breakfast", "lunch", "dinner"], goal_keys: ["lose_weight"], status: "hidden", sort_order: 10,
    meal_plan_items: [
      item(1, "breakfast", IDS.oats), item(1, "lunch", IDS.chicken), item(1, "dinner", IDS.bowl, IDS.rice),
      item(2, "breakfast", IDS.oats), item(2, "lunch", IDS.chicken), item(2, "dinner", IDS.bowl, IDS.rice),
    ],
    ...overrides,
  };
}

const snackRow = () => planRow({ id: IDS.snack, slug: "nuede-snack", name: "Nuede Snack", duration_days: 1, included_slots: ["snack"], meal_plan_items: [item(1, "snack", IDS.nuts)] });
const draftRow = () => planRow({ id: IDS.draft, slug: "nuede-draft", name: "Nuede Draft", meal_plan_items: [item(1, "breakfast", IDS.oats)] });

const settingsRow = (overrides = {}) => ({ discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: null, ...overrides });

/** Builds the admin pricing context the Meal Plans page builds. */
function adminContext({ rows = products(), plans = [planRow()], costs = costRows(), settings = settingsRow() } = {}) {
  const lookup = buildCatalogLookup(rows, plans);
  return { lookup, catalog: toAdminMealCatalog(lookup), costs: costs === null ? null : mealCostMap(costs), settings: settings === null ? null : pricingSettingsFromRow(settings) };
}

/** Returns a shallow copy of a row without one key. */
function without(row, key) {
  const copy = { ...row };
  delete copy[key];
  return copy;
}

/** Builds the real server quote context from the same rows (as the loader would). */
function serverContext({ rows = products(), plans = [planRow()], costs = costRows(), settings = settingsRow() } = {}) {
  return buildMealPlanQuoteContext({
    plans: plans.map((plan) => without(plan, "meal_plan_items")),
    items: plans.flatMap((plan) => plan.meal_plan_items.map((entry) => ({ ...entry, meal_plan_id: plan.id }))),
    products: rows.map((product) => without(product, "product_variants")),
    variants: rows.flatMap((product) => product.product_variants || []),
    costs,
    settings,
  });
}

// ---------------------------------------------------------------------------
// 11.1 Fixed plan price removed.

test("the admin plan form has no price and never writes the deprecated column", async () => {
  assert.equal("priceNgn" in mealPlanAdminFormSchema.shape, false);
  const form = { name: "Nuede Lean", slug: "nuede-lean", tagline: "", description: "", durationDays: "2", includedSlots: ["breakfast"], goalKeys: [], status: "available" };
  assert.equal(mealPlanAdminFormSchema.safeParse(form).success, true, "a visible plan no longer needs a price");
  const parsed = mealPlanAdminFormSchema.parse({ ...form, priceNgn: "45000" });
  assert.equal("priceNgn" in parsed, false, "a stray price is stripped, never validated or saved");
  assert.deepEqual(Object.keys(detailsFormToRecord(parsed)).sort(), ["description", "goal_keys", "name", "tagline"]);
  assert.equal("priceNgn" in planToDetailsFormValues(planRow({ price_kobo: 4_500_000 })), false);
  assert.equal("priceKobo" in normalizePlan(planRow({ price_kobo: 4_500_000 })), false);

  const dialog = await read("apps/admin/src/features/meal-plans/components/MealPlanDetailsDialog.jsx");
  assert.doesNotMatch(dialog, /Plan price \(NGN\)|priceNgn/);
  assert.match(dialog, /price is calculated from its meals' prices and your meal plan pricing settings/);
  const card = await read("apps/admin/src/features/meal-plans/components/MealPlanCard.jsx");
  assert.doesNotMatch(card, /priceKobo|No price set/);
  const api = await read("apps/admin/src/features/meal-plans/api/mealPlansApi.js");
  assert.doesNotMatch(api, /"image_path", "price_kobo"/, "the plan's own price is not read");
  const model = await read("apps/admin/src/features/meal-plans/utils/mealPlanAdminModel.js");
  assert.doesNotMatch(model, /Set a price before publishing this plan|price_kobo: values|plan\.price_kobo/);
});

test("publish readiness requires every scheduled meal priced, matching the Cycle 9 guard", () => {
  const priced = adminContext();
  const plan = normalizePlan(planRow());
  const ready = getPublishReadiness(plan, priced.lookup);
  assert.deepEqual(ready.reasons, []);
  assert.equal(ready.guardReady, true);

  const unpricedRows = products({ [IDS.chicken]: { price_kobo: null, status: "price_pending" } });
  const unpriced = getPublishReadiness(plan, buildCatalogLookup(unpricedRows, [planRow()]));
  assert.equal(unpriced.reasons[0], "Set a price for every meal in this plan before publishing.");
  assert.equal(unpriced.guardReady, false, "the database guard refuses unpriced meals, so sold out is refused too");
  assert.ok(unpriced.reasons.some((reason) => /Creamy Chicken is not currently orderable \(Price pending\)/.test(reason)));

  const optionRows = products({ [IDS.bowl]: { product_variants: products().find(({ id }) => id === IDS.bowl).product_variants.map((variant) => variant.id === IDS.rice ? { ...variant, price_kobo: null } : variant) } });
  assert.ok(getPublishReadiness(plan, buildCatalogLookup(optionRows, [planRow()])).reasons.includes("Set a price for every meal in this plan before publishing."), "the scheduled option's price counts for grouped meals");

  const incomplete = getPublishReadiness(normalizePlan(draftRow()), priced.lookup);
  assert.deepEqual(incomplete.reasons, ["Fill every meal before publishing: 1 of 6 filled."], "schedule first; no price reason for a plan");
});

// ---------------------------------------------------------------------------
// 11.2 Pricing preview.

test("pricing preview shows meals total, discount, customer price, cost and margin, and matches the server", () => {
  const context = adminContext();
  const preview = planPricingPreview(normalizePlan(planRow()), context);
  assert.equal(preview.state, "ready");
  assert.equal(preview.mealsTotalKobo, 2_700_000);
  assert.equal(preview.discountKobo, 270_000);
  assert.equal(preview.subtotalKobo, 2_430_000);
  assert.equal(preview.discountLabel, "10%");
  assert.equal(preview.costTotalKobo, 1_300_000);
  assert.equal(preview.marginBps, 4650, "(2,430,000 − 1,300,000) ÷ 2,430,000, rounded down");
  assert.equal(preview.marginLabel, "46.5%");
  assert.deepEqual(preview.warnings, []);
  assert.equal(preview.needsAttention, false);

  const server = quoteMealPlan(serverContext(), { id: IDS.lean }, []).pricing;
  assert.equal(preview.subtotalKobo, server.subtotalKobo);
  assert.equal(preview.costTotalKobo, server.costTotalKobo);
  assert.deepEqual([...preview.flags], [...server.flags]);
});

test("every pricing flag maps to its plain-language message and agrees with the server", () => {
  const cases = [
    {
      name: "discount capped by margin",
      setup: { settings: settingsRow({ min_margin_bps: 5000 }) },
      flags: ["discount_capped_by_margin"],
      message: "Discount reduced to 3.7% on this plan to keep your 50% margin.",
      attention: true,
    },
    {
      name: "below margin at full price",
      setup: { settings: settingsRow({ min_margin_bps: 6000 }) },
      flags: ["below_margin_at_full_price"],
      message: "Below your minimum margin even at full price. Review meal prices or costs.",
      attention: true,
    },
    {
      name: "cost missing",
      setup: { costs: costRows().filter(({ product_id }) => product_id !== IDS.chicken) },
      flags: ["cost_missing"],
      message: "1 meal has no cost price, so this plan gets no discount.",
      attention: true,
    },
    {
      name: "minimum price floor",
      setup: { settings: settingsRow({ discount_bps: 5000, min_margin_bps: 0, min_price_per_meal_kobo: 400_000 }) },
      flags: ["min_price_floor_applied"],
      message: "Raised to your minimum price per meal.",
      attention: false,
    },
  ];
  for (const entry of cases) {
    const preview = planPricingPreview(normalizePlan(planRow()), adminContext(entry.setup));
    const server = quoteMealPlan(serverContext(entry.setup), { id: IDS.lean }, []).pricing;
    assert.deepEqual([...preview.flags], entry.flags, entry.name);
    assert.deepEqual([...server.flags], entry.flags, `${entry.name}: server`);
    assert.equal(preview.subtotalKobo, server.subtotalKobo, `${entry.name}: same price as the server`);
    assert.deepEqual(preview.warnings.map(({ message }) => message), [entry.message], entry.name);
    assert.equal(preview.needsAttention, entry.attention, entry.name);
  }

  const missing = planPricingPreview(normalizePlan(planRow()), adminContext({ costs: costRows().filter(({ product_id, variant_id }) => product_id !== IDS.chicken && variant_id !== IDS.rice) }));
  assert.equal(missing.warnings[0].message, "2 meals have no cost price, so this plan gets no discount.", "distinct meals, not slots");
  assert.deepEqual(missing.warnings[0].link, { to: MENU_NO_COST_FILTER_PATH, label: "Show meals with no cost price" });
  assert.equal(MENU_NO_COST_FILTER_PATH, "/menu?gaps=no_cost");
  assert.equal(missing.marginLabel, "Unknown (missing cost price)");
  assert.equal(missing.costTotalKobo, null);
  assert.equal(missing.subtotalKobo, missing.mealsTotalKobo, "A7: no discount");

  // Unknown flags are ignored; known flags keep the engine's order.
  assert.deepEqual(pricingFlagMessages(["cost_missing", "not_a_flag", "discount_capped_by_margin"], { appliedDiscountBps: 749, minMarginBps: 2000, missingCostCount: 3 }).map(({ flag }) => flag), ["discount_capped_by_margin", "cost_missing"]);
  assert.equal(pricingFlagMessages(["discount_capped_by_margin"], { appliedDiscountBps: 749, minMarginBps: 2000 })[0].message, "Discount reduced to 7.49% on this plan to keep your 20% margin.");
});

test("margin % covers zero cost, a ₦0 price, missing cost and unavailable costs", () => {
  const zero = planPricingPreview(normalizePlan(planRow()), adminContext({ costs: costRows().map((row) => ({ ...row, cost_kobo: 0 })) }));
  assert.equal(zero.costTotalKobo, 0);
  assert.equal(zero.marginBps, 10_000);
  assert.equal(zero.marginLabel, "100%");

  const free = products({ [IDS.nuts]: { price_kobo: 0 } });
  const freePlan = planPricingPreview(normalizePlan(snackRow()), adminContext({ rows: free, plans: [snackRow()], costs: [{ product_id: IDS.nuts, variant_id: null, cost_kobo: 0 }], settings: settingsRow({ min_margin_bps: 0 }) }));
  assert.equal(freePlan.subtotalKobo, 0);
  assert.equal(freePlan.marginBps, null);
  assert.equal(freePlan.marginLabel, "None (price is ₦0)");
  assert.equal(marginLabel(null, { costKnown: false }), "Unknown (missing cost price)");
  assert.equal(marginLabel(-450, { costKnown: true }), "-4.5%");

  const noCosts = planPricingPreview(normalizePlan(planRow()), adminContext({ costs: null }));
  assert.equal(noCosts.state, "ready");
  assert.equal(noCosts.costsAvailable, false);
  assert.equal(noCosts.marginLabel, "Unavailable (cost prices could not be loaded)");
  assert.deepEqual([...noCosts.flags], [], "preview mode: no cost_missing flag");
});

test("plans that can't be priced say why, and the page summary counts plans needing attention", () => {
  const context = adminContext({ plans: [planRow(), draftRow()] });
  const incomplete = planPricingPreview(normalizePlan(draftRow()), context);
  assert.equal(incomplete.state, "incomplete");
  assert.equal(incomplete.message, "Fill every meal to see this plan's price: 1 of 6 filled.");

  const unpricedRows = products({ [IDS.chicken]: { price_kobo: null } });
  const unpriced = planPricingPreview(normalizePlan(planRow()), adminContext({ rows: unpricedRows }));
  assert.equal(unpriced.state, "unpriced");
  assert.equal(unpriced.needsAttention, true);

  const noSettings = planPricingPreview(normalizePlan(planRow()), adminContext({ settings: null }));
  assert.equal(noSettings.state, "settings_unavailable");
  assert.equal(pricingSettingsFromRow({ discount_bps: 1000, min_margin_bps: 10_000, min_price_per_meal_kobo: null }), null, "out-of-range settings are never 'no rules'");
  assert.equal(pricingSettingsFromRow({ discount_bps: 1.5, min_margin_bps: 0 }), null);

  const ok = planPricingPreview(normalizePlan(planRow()), context);
  const capped = planPricingPreview(normalizePlan(planRow()), adminContext({ settings: settingsRow({ min_margin_bps: 5000 }) }));
  const floor = planPricingPreview(normalizePlan(planRow()), adminContext({ settings: settingsRow({ discount_bps: 5000, min_margin_bps: 0, min_price_per_meal_kobo: 400_000 }) }));
  assert.deepEqual(pricingAttentionSummary([ok, capped, incomplete, floor, unpriced]), { total: 5, attention: 3, tone: "warning", message: "3 of 5 plans need attention" });
  assert.equal(pricingAttentionSummary([ok, capped]).message, "1 of 2 plans needs attention");
  assert.equal(pricingAttentionSummary([ok, floor]).message, "All 2 plans meet your pricing rules.");
  assert.equal(pricingAttentionSummary([ok, noSettings]).tone, "neutral");
});

// ---------------------------------------------------------------------------
// 11.3 Allergy check and coverage matrix.

test("the allergy check shows the substituted schedule and price after swaps, exactly as the server quotes it", () => {
  const context = adminContext();
  const check = planAllergyCheck(normalizePlan(planRow()), context, ["dairy"]);
  assert.equal(check.state, "ready");
  assert.equal(check.substitutionCount, 4);
  assert.equal(check.unresolvedCount, 0);
  assert.deepEqual(check.rows.map(({ key, meal, swapped }) => [key, meal, swapped]), [
    ["1:breakfast", "Yam Porridge", true],
    ["1:lunch", "Chicken Salad Bowl", true],
    ["1:dinner", "Build a Bowl (Rice)", false],
    ["2:breakfast", "Yam Porridge", true],
    ["2:lunch", "Fish Wrap", true],
    ["2:dinner", "Build a Bowl (Rice)", false],
  ]);
  assert.equal(check.rows[1].replacesText, "Replaces Creamy Chicken · contains dairy");
  assert.equal(check.rows.some(({ meal: name }) => name === "Pepper Soup"), false, "a disabled category is never a swap");

  const server = quoteMealPlan(serverContext(), { id: IDS.lean }, ["dairy"]);
  assert.deepEqual(check.rows.map(({ dayNumber, mealSlot }) => `${dayNumber}:${mealSlot}`), server.substitution.items.map(({ dayNumber, mealSlot }) => `${dayNumber}:${mealSlot}`));
  assert.deepEqual(server.substitution.items.map(({ productId }) => productId), [IDS.yam, IDS.salad, IDS.bowl, IDS.yam, IDS.wrap, IDS.bowl]);
  assert.equal(check.price.subtotalKobo, server.pricing.subtotalKobo);
  assert.equal(check.price.mealsTotalKobo, 2 * 350_000 + 550_000 + 500_000 + 2 * 450_000, "A2: swapped meals at their own price");

  const egg = planAllergyCheck(normalizePlan(planRow()), context, ["egg"]);
  assert.equal(egg.rows[2].meal, "Build a Bowl (Beans)", "same-meal option first");
  assert.equal(egg.rows[2].replacesText, "Replaces Build a Bowl (Rice) · contains eggs");

  const unconfirmed = adminContext({ rows: products({ [IDS.chicken]: { allergens: [], allergens_confirmed: false } }) });
  const fish = planAllergyCheck(normalizePlan(planRow()), unconfirmed, ["fish"]);
  assert.equal(fish.rows[1].replacesText, "Replaces Creamy Chicken · allergen information not confirmed");

  const nuts = planAllergyCheck(normalizePlan(snackRow()), adminContext({ plans: [snackRow()] }), ["peanut"]);
  assert.equal(nuts.unresolvedCount, 1);
  assert.equal(nuts.rows[0].unresolvedText, "Can't be made safe: contains groundnuts / peanuts");

  assert.equal(planAllergyCheck(normalizePlan(draftRow()), context, ["dairy"]).state, "incomplete");
  const gone = adminContext({ rows: products().filter(({ id }) => id !== IDS.chicken), plans: [] });
  assert.equal(planAllergyCheck(normalizePlan(planRow()), gone, ["dairy"]).state, "unavailable");
});

test("the coverage matrix shows no swaps, swaps and unresolved slots per allergen, with text labels", () => {
  const plans = [planRow(), snackRow(), draftRow()];
  const context = adminContext({ plans });
  const matrix = allergenCoverageMatrix(plans.map(normalizePlan), context);
  assert.deepEqual(matrix.allergens.map(({ key }) => key), ["peanut", "tree_nut", "dairy", "egg", "fish", "shellfish", "gluten", "soy", "sesame"]);
  const [lean, snack, draft] = matrix.rows;
  assert.deepEqual(lean.cells.map(({ text }) => text), ["✓ no swaps", "✓ no swaps", "4 swaps", "2 swaps", "✓ no swaps", "✓ no swaps", "✓ no swaps", "✓ no swaps", "✓ no swaps"]);
  assert.deepEqual(snack.cells.slice(0, 3).map(({ status, text }) => [status, text]), [["unresolved", "✗ 1 slot can't be made safe"], ["unresolved", "✗ 1 slot can't be made safe"], ["clear", "✓ no swaps"]]);
  assert.equal(snack.cells[0].label, "Nuede Snack, Groundnuts / peanuts: 1 slot can't be made safe");
  assert.equal(lean.cells[2].label, "Nuede Lean, Dairy: 4 swaps");
  assert.equal(lean.cells[0].label, "Nuede Lean, Groundnuts / peanuts: no swaps needed");
  assert.ok(draft.cells.every(({ status, text }) => status === "incomplete" && text === "—"));

  // Each cell agrees with the server for that single allergen.
  const server = serverContext({ plans });
  for (const row of matrix.rows.slice(0, 2)) {
    for (const cell of row.cells) {
      const quote = quoteMealPlan(server, { id: row.planId }, [cell.allergen]);
      const expected = quote.substitution.unresolved.length ? "unresolved" : quote.substitution.substitutionCount ? "swaps" : "clear";
      assert.equal(cell.status, expected, `${row.planName} × ${cell.allergen}`);
    }
  }

  // Deterministic: catalog order and repeated runs don't change it.
  const reversed = adminContext({ rows: [...products()].reverse(), plans });
  assert.deepEqual(allergenCoverageMatrix(plans.map(normalizePlan), reversed), matrix);
  assert.deepEqual(allergenCoverageMatrix(plans.map(normalizePlan), context), matrix);
});

// ---------------------------------------------------------------------------
// 11.4 Orders.

const v2Order = (overrides = {}) => ({
  order_type: "meal_plan", subtotal_kobo: 2_430_000, delivery_fee_kobo: 400_000, total_kobo: 2_830_000,
  meal_plan_meals_total_kobo: 2_700_000, meal_plan_discount_kobo: 270_000, meal_plan_discount_bps_applied: 1000,
  meal_plan_cost_total_kobo: 1_300_000, meal_plan_pricing_flags: [], meal_plan_substitution_count: 2,
  ...overrides,
});

test("order detail model: swapped lines say what they replaced and why", () => {
  assert.deepEqual(orderItemSwap({ product_name: "Chicken Salad Bowl", replaced_product_name: "Creamy Chicken", replaced_variant_name: null, substitution_allergens: ["dairy"] }), {
    replacedLabel: "Creamy Chicken", allergens: ["Dairy"], text: "Swapped from Creamy Chicken · Dairy",
  });
  assert.equal(orderItemSwap({ replaced_product_name: "Build a Bowl", replaced_variant_name: "Rice", substitution_allergens: ["egg", "dairy"] }).text, "Swapped from Build a Bowl (Rice) · Dairy, Eggs");
  assert.equal(orderItemSwap({ replaced_product_name: "Oat Bowl", substitution_allergens: [] }).text, "Swapped from Oat Bowl · allergen information not confirmed");
  assert.equal(orderItemSwap({ replaced_product_name: "Oat Bowl", substitution_allergens: ["new_key"] }).text, "Swapped from Oat Bowl · new_key", "unknown keys stay visible");
  for (const legacy of [{ product_name: "Oat Bowl" }, { replaced_product_name: null, substitution_allergens: [] }, { replaced_product_name: "  " }]) assert.equal(orderItemSwap(legacy), null);
});

test("order detail model: price block, internal cost and margin, flags, and legacy orders", () => {
  const pricing = orderMealPlanPricing(v2Order());
  assert.equal(pricing.mealsTotalKobo, 2_700_000);
  assert.equal(pricing.discountKobo, 270_000);
  assert.equal(pricing.discountLabel, "10%");
  assert.equal(pricing.subtotalKobo, 2_430_000);
  assert.equal(pricing.deliveryFeeKobo, 400_000);
  assert.equal(pricing.totalKobo, 2_830_000);
  assert.equal(pricing.internal.costTotalKobo, 1_300_000);
  assert.equal(pricing.internal.marginLabel, "46.5%");
  assert.deepEqual(pricing.internal.warnings, []);

  const capped = orderMealPlanPricing(v2Order({ meal_plan_pricing_flags: ["discount_capped_by_margin"], meal_plan_discount_bps_applied: 749, meal_plan_discount_kobo: 202_230, subtotal_kobo: 2_497_770 }));
  assert.equal(capped.discountLabel, "7.49%");
  assert.deepEqual(capped.internal.warnings.map(({ message }) => message), ["The discount was reduced to 7.49% to keep the minimum margin."]);
  const missing = orderMealPlanPricing(v2Order({ meal_plan_cost_total_kobo: null, meal_plan_pricing_flags: ["cost_missing"], meal_plan_discount_kobo: 0, meal_plan_discount_bps_applied: 0, subtotal_kobo: 2_700_000 }));
  assert.equal(missing.internal.marginLabel, "Unknown (missing cost price)");
  assert.deepEqual(missing.internal.warnings.map(({ message, link }) => [message, link]), [["Some meals had no cost price, so no discount was given.", null]]);
  assert.equal(orderMealPlanPricing(v2Order({ meal_plan_meals_total_kobo: "2700000", meal_plan_discount_kobo: "270000", subtotal_kobo: "2430000" })).subtotalKobo, 2_430_000, "bigint text is read exactly");

  const legacy = { order_type: "meal_plan", subtotal_kobo: 2_500_000, delivery_fee_kobo: 200_000, total_kobo: 2_700_000, meal_plan_meals_total_kobo: null, meal_plan_discount_kobo: null, meal_plan_discount_bps_applied: null, meal_plan_cost_total_kobo: null, meal_plan_pricing_flags: [], meal_plan_substitution_count: null };
  assert.equal(orderMealPlanPricing(legacy), null, "pre-v2 plan orders show no new block");
  assert.equal(orderMealPlanPricing({ order_type: "cart", subtotal_kobo: 1, total_kobo: 1 }), null);

  assert.equal(hasAllergySwaps({ order_type: "meal_plan", meal_plan_substitution_count: 2 }), true);
  assert.equal(hasAllergySwaps({ order_type: "meal_plan", meal_plan_substitution_count: 0 }), false);
  assert.equal(hasAllergySwaps({ order_type: "meal_plan", meal_plan_substitution_count: null }), false);
  assert.equal(hasAllergySwaps({ order_type: "meal_plan" }), false, "rows from an older RPC have no count");
  assert.equal(hasAllergySwaps({ order_type: "cart", meal_plan_substitution_count: 3 }), false);
});

test("order screens select the new columns, flag swaps for the kitchen and label cost data internal", async () => {
  const api = await read("apps/admin/src/features/orders/api/ordersApi.js");
  for (const column of ["meal_plan_meals_total_kobo", "meal_plan_discount_kobo", "meal_plan_discount_bps_applied", "meal_plan_cost_total_kobo", "meal_plan_pricing_flags", "meal_plan_substitution_count", "replaced_product_id", "replaced_variant_id", "replaced_product_name", "replaced_variant_name", "substitution_allergens"]) {
    assert.match(api, new RegExp(`\\b${column}\\b`), column);
  }
  const sections = await read("apps/admin/src/features/orders/components/OrderDetailSections.jsx");
  assert.match(sections, /export function MealPlanPricingCard/);
  assert.match(sections, /Internal: never shown to customers/);
  assert.match(sections, /<SwapNotice swap=\{orderItemSwap\(item\)\} \/>/);
  assert.match(sections, /swapped for the customer's allergies/);
  const page = await read("apps/admin/src/pages/OrderDetailPage.jsx");
  assert.match(page, /<MealPlanPricingCard order=\{order\} \/>/);
  const list = await read("apps/admin/src/features/orders/components/OrdersList.jsx");
  assert.equal((list.match(/hasAllergySwaps\(order\) \? <StatusBadge tone="warning">Allergy swaps<\/StatusBadge>/g) || []).length, 2, "desktop and mobile");
});

// ---------------------------------------------------------------------------
// Meal Plans page wiring and the cost-data boundary.

test("the Meal Plans page loads costs and settings once and shows previews, the summary, coverage and the allergy check", async () => {
  const page = await read("apps/admin/src/pages/MealPlansPage.jsx");
  assert.match(page, /useMealCosts\(\)/);
  assert.match(page, /useMealPlanPricingSettings\(\)/);
  assert.match(page, /planPricingPreview\(plan, pricingContext\)/);
  assert.match(page, /pricingAttentionSummary\(/);
  assert.match(page, /<AllergenCoverageMatrix matrix=\{coverage\}/);
  assert.match(page, /<MealPlanAllergyCheckDialog/);
  const matrix = await read("apps/admin/src/features/meal-plans/components/AllergenCoverageMatrix.jsx");
  assert.match(matrix, /unresolved slots? usually mean no meal tagged for that slot is free of that allergen|usually mean no meal tagged for that slot is free of that allergen/i);
  assert.match(matrix, /aria-label=\{`\$\{cell\.label\}\. Open the allergy check\.`\}/);
  const dialog = await read("apps/admin/src/features/meal-plans/components/MealPlanAllergyCheckDialog.jsx");
  assert.match(dialog, />Swapped</);
  assert.match(dialog, /Price after swaps/);
  const menu = await read("apps/admin/src/pages/MenuPage.jsx");
  assert.match(menu, /filtersFromLink\(searchParams\)/);
});

test("cost, margin and pricing-flag code stays in the admin app", async () => {
  const listFiles = async (directory) => {
    const entries = await readdir(path.join(repositoryRoot, directory), { withFileTypes: true, recursive: true });
    return entries.filter((entry) => entry.isFile() && /\.(js|jsx|mjs)$/.test(entry.name)).map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));
  };
  const storefrontFiles = await listFiles("apps/storefront/src");
  assert.ok(storefrontFiles.length > 50, "the scan really reads the storefront");
  assert.ok(storefrontFiles.some((file) => file.endsWith("PlanPrice.jsx")));
  for (const file of storefrontFiles) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /mealPlanPricingCopy|mealPlanAdminModel|pricingFlagMessages|planPricingPreview|meal_plan_cost_total_kobo|meal_plan_pricing_flags/, file);
  }
  const migration = await read("supabase/migrations/20261130000300_meal_plan_v2_admin_visibility.sql");
  assert.doesNotMatch(migration, /cost_total|min_margin|meal_costs|grant [^;]* to anon/i, "the migration adds no cost data and no anon grant");
});

// ---------------------------------------------------------------------------
// 11.5 Analytics.

test("meal-plan discount summary sums exactly and handles pre-v2 rows and older responses", () => {
  assert.deepEqual(mealPlanDiscountSummary([
    { meal_plan_name: "Lean", paid_orders: 2, revenue_kobo: "3717000", meals_total_kobo: "3130000", discount_kobo: "213000", orders_with_swaps: 1 },
    { meal_plan_name: "Old", paid_orders: 1, revenue_kobo: "2700000", meals_total_kobo: "0", discount_kobo: "0", orders_with_swaps: 0 },
  ]), { discountKobo: "213000", mealsTotalKobo: "3130000", paidOrders: 3, ordersWithSwaps: 1, available: true });
  assert.equal(mealPlanDiscountSummary([{ discount_kobo: "9007199254740993" }, { discount_kobo: "1" }]).discountKobo, "9007199254740994", "BigInt, no float rounding");
  assert.equal(mealPlanDiscountSummary([{ meal_plan_name: "Lean", paid_orders: 1, revenue_kobo: "100" }]).available, false, "hidden until the migration is applied");
  assert.deepEqual(mealPlanDiscountSummary(undefined), { discountKobo: "0", mealsTotalKobo: "0", paidOrders: 0, ordersWithSwaps: 0, available: true });
});

test("the analytics page shows the discounts figure next to the meal-plan sales", async () => {
  const page = await read("apps/admin/src/pages/AnalyticsPage.jsx");
  assert.match(page, /<MealPlanDiscountSummary rows=\{data\.meal_plan_sales\} \/><MealPlanSalesTable rows=\{data\.meal_plan_sales\} \/>/);
  const tables = await read("apps/admin/src/features/analytics/components/AnalyticsTables.jsx");
  assert.match(tables, /label="Meal plan discounts given"/);
  assert.match(tables, /Discount given/);
  assert.match(tables, /Orders with swaps/);
});

test("the Cycle 11 migration still holds the newest analytics and order-list definitions", async () => {
  const files = (await readdir(path.join(repositoryRoot, "supabase/migrations"))).filter((name) => name.endsWith(".sql")).sort();
  const cycle11Index = files.indexOf("20261130000300_meal_plan_v2_admin_visibility.sql");
  assert.ok(cycle11Index >= 0, "the Cycle 11 migration exists");
  // Later migrations may add features, but must not redefine what Cycle 11 rebuilt.
  for (const later of files.slice(cycle11Index + 1)) {
    assert.doesNotMatch(await read(`supabase/migrations/${later}`), /function public\.(get_admin_sales_analytics|list_admin_orders)\b|view private\.meal_plan_sales\b/, `${later} must not redefine Cycle 11 definitions`);
  }
  const migration = await read("supabase/migrations/20261130000300_meal_plan_v2_admin_visibility.sql");
  const previous = await read("supabase/migrations/20261103000200_meal_plan_sales_analytics.sql");
  // The RPC is the previous definition with only the meal_plan_sales block extended.
  const strip = (text) => text.replace(/\r\n/g, "\n");
  const before = strip(previous).slice(strip(previous).indexOf("create or replace function public.get_admin_sales_analytics"));
  const after = strip(migration).slice(strip(migration).indexOf("create or replace function public.get_admin_sales_analytics"), strip(migration).indexOf("-- 3. Admin order list."));
  const head = (text) => text.slice(0, text.indexOf("-- Fixed meal plans: one row per plan"));
  assert.equal(head(after), head(before), "everything before the meal_plan_sales block is unchanged");
  assert.match(migration, /grant execute on function public\.get_admin_sales_analytics\(date, date\) to authenticated;/);
  assert.match(migration, /revoke all on private\.meal_plan_sales from public, anon, authenticated;/);
  assert.match(migration, /drop function public\.list_admin_orders\(text, text, text, text, text, date, date, integer, integer\);/);
});

test("analytics and order-list migration: new aggregates, unchanged columns and privileges (PGlite)", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  // Focused stand-ins for the tables the views and functions read. The views
  // and functions under test are the real migration files.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema private;
    create function private.is_active_admin() returns boolean language sql stable as $$
      select current_setting('nuede_test.active_admin', true) = 'true';
    $$;
    create table public.orders (
      id uuid primary key, order_reference text, order_type text, customer_name text, customer_phone text,
      payment_method text, payment_status text, fulfilment_status text default 'pending', delivery_zone_id uuid,
      delivery_zone_name text, subtotal_kobo bigint, delivery_fee_kobo bigint, total_kobo bigint,
      created_at timestamptz default '2026-12-01T10:00:00Z', updated_at timestamptz default now(),
      meal_plan_id uuid, meal_plan_name text, paid_at timestamptz,
      customer_allergies text[] not null default '{}', customer_allergies_other text,
      meal_plan_meals_total_kobo bigint, meal_plan_discount_kobo bigint, meal_plan_discount_bps_applied integer,
      meal_plan_cost_total_kobo bigint, meal_plan_pricing_flags text[] not null default '{}', meal_plan_substitution_count integer
    );
    create table public.order_items (
      id uuid primary key, order_id uuid, product_id uuid, product_name text, variant_id uuid,
      variant_name text, unit_base_price_kobo bigint, quantity integer
    );
    create table public.order_item_addons (order_item_id uuid, addon_id uuid, addon_name text, unit_price_kobo bigint);
    create table public.payments (id uuid primary key default gen_random_uuid(), order_id uuid, provider_reference text, created_at timestamptz default now());
    create view private.analytics_eligible_sales as
      select id as order_id, order_reference, order_type, payment_method, delivery_zone_id,
        delivery_zone_name, subtotal_kobo, delivery_fee_kobo, total_kobo as revenue_kobo, paid_at,
        (paid_at at time zone 'Africa/Lagos')::date as sale_date
      from public.orders where payment_status = 'paid';
  `);
  const cycle16 = await read("supabase/migrations/20260903000500_add_first_party_sales_analytics.sql");
  await db.exec(cycle16.slice(cycle16.indexOf("create or replace view private.daily_sales"), cycle16.indexOf("revoke all on private.analytics_eligible_sales")));
  await db.exec(await read("supabase/migrations/20261103000200_meal_plan_sales_analytics.sql"));
  const orders = await read("supabase/migrations/20260903000400_enable_admin_order_management.sql");
  await db.exec(orders.slice(orders.indexOf("create or replace function public.list_admin_orders"), orders.indexOf("create or replace function private.can_transition_fulfilment_status")));
  await db.exec(await read("supabase/migrations/20261103000300_admin_orders_meal_plan_fields.sql"));

  const columns = async () => (await db.query("select column_name::text as name, data_type::text as type from information_schema.columns where table_schema = 'private' and table_name = 'meal_plan_sales' order by ordinal_position")).rows;
  const privileges = async () => (await db.query(`select
    has_table_privilege('anon', 'private.meal_plan_sales', 'SELECT') as anon_view,
    has_table_privilege('authenticated', 'private.meal_plan_sales', 'SELECT') as auth_view,
    has_function_privilege('anon', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE') as anon_rpc,
    has_function_privilege('authenticated', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE') as auth_rpc,
    has_function_privilege('anon', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE') as anon_list,
    has_function_privilege('authenticated', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE') as auth_list,
    (select prosecdef from pg_proc where oid = 'public.get_admin_sales_analytics(date,date)'::regprocedure) as rpc_definer,
    (select prosecdef from pg_proc where proname = 'list_admin_orders') as list_definer`)).rows[0];
  const columnsBefore = await columns();
  const privilegesBefore = await privileges();

  await db.exec(await read("supabase/migrations/20261130000300_meal_plan_v2_admin_visibility.sql"));

  const columnsAfter = await columns();
  assert.deepEqual(columnsAfter.slice(0, columnsBefore.length), columnsBefore, "existing columns keep their names, types and order");
  assert.deepEqual(columnsAfter.slice(columnsBefore.length), [
    { name: "meals_total_kobo", type: "bigint" },
    { name: "discount_kobo", type: "bigint" },
    { name: "orders_with_swaps", type: "bigint" },
  ]);
  assert.deepEqual(await privileges(), privilegesBefore, "privileges and security-definer settings are unchanged");
  assert.deepEqual(privilegesBefore, { anon_view: false, auth_view: false, anon_rpc: false, auth_rpc: true, anon_list: false, auth_list: true, rpc_definer: true, list_definer: true });

  await db.exec(`
    insert into public.orders (id, order_reference, order_type, customer_name, customer_phone, payment_method, payment_status, delivery_zone_name, subtotal_kobo, delivery_fee_kobo, total_kobo, created_at, meal_plan_id, meal_plan_name, paid_at, meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied, meal_plan_cost_total_kobo, meal_plan_pricing_flags, meal_plan_substitution_count) values
      ('18100000-0000-4000-8000-000000000001','NUE-C11-SWAPS','meal_plan','Ada','0801','paystack','paid','Central',1917000,400000,2317000,'2026-12-01T10:00:00Z','${IDS.lean}','Nuede Lean','2026-12-02T10:00:00Z',2130000,213000,1000,1500000,'{}',2),
      ('18100000-0000-4000-8000-000000000002','NUE-C11-NOSWAP','meal_plan','Bola','0802','paystack','paid','Central',1000000,400000,1400000,'2026-12-01T11:00:00Z','${IDS.lean}','Nuede Lean','2026-12-02T11:00:00Z',1000000,0,0,null,'{cost_missing}',0),
      ('18100000-0000-4000-8000-000000000003','NUE-C11-LEGACY','meal_plan','Chi','0803','paystack','paid','Central',2500000,200000,2700000,'2026-12-01T12:00:00Z',null,'Old Plan','2026-12-02T12:00:00Z',null,null,null,null,'{}',null),
      ('18100000-0000-4000-8000-000000000004','NUE-C11-UNPAID','meal_plan','Dayo','0804','whatsapp','unpaid','Central',900000,0,900000,'2026-12-01T13:00:00Z','${IDS.lean}','Nuede Lean',null,1000000,100000,1000,600000,'{}',3),
      ('18100000-0000-4000-8000-000000000005','NUE-C11-CART','cart','Efe','0805','paystack','paid','Central',500000,100000,600000,'2026-12-01T14:00:00Z',null,null,'2026-12-02T13:00:00Z',null,null,null,null,'{}',null);
  `);

  const view = (await db.query("select meal_plan_name, paid_orders::int, revenue_kobo::text, meals_total_kobo::text, discount_kobo::text, orders_with_swaps::int from private.meal_plan_sales order by meal_plan_name")).rows;
  assert.deepEqual(view, [
    { meal_plan_name: "Nuede Lean", paid_orders: 2, revenue_kobo: "3717000", meals_total_kobo: "3130000", discount_kobo: "213000", orders_with_swaps: 1 },
    { meal_plan_name: "Old Plan", paid_orders: 1, revenue_kobo: "2700000", meals_total_kobo: "0", discount_kobo: "0", orders_with_swaps: 0 },
  ], "the unpaid order is excluded; the pre-v2 order adds zero");

  await db.exec("set nuede_test.active_admin = 'false'");
  await assert.rejects(db.query("select public.get_admin_sales_analytics('2026-12-01', '2026-12-03')"), /ADMIN_ACCESS_REQUIRED/);
  await assert.rejects(db.query("select * from public.list_admin_orders()"), /ADMIN_ACCESS_REQUIRED/);
  await db.exec("set nuede_test.active_admin = 'true'");
  const payload = (await db.query("select public.get_admin_sales_analytics('2026-12-01', '2026-12-03') as result")).rows[0].result;
  assert.deepEqual(payload.meal_plan_sales, [
    { meal_plan_id: IDS.lean, meal_plan_name: "Nuede Lean", paid_orders: 2, revenue_kobo: "3717000", meals_total_kobo: "3130000", discount_kobo: "213000", orders_with_swaps: 1 },
    { meal_plan_id: null, meal_plan_name: "Old Plan", paid_orders: 1, revenue_kobo: "2700000", meals_total_kobo: "0", discount_kobo: "0", orders_with_swaps: 0 },
  ]);
  assert.equal(payload.order_type_sales.find(({ order_type }) => order_type === "meal_plan").revenue_kobo, "6417000", "plan rows still reconcile with order_type_sales");
  for (const key of ["range", "summary", "daily_sales", "product_sales", "variant_sales", "addon_sales", "delivery_zone_sales", "payment_method_sales", "order_activity", "order_type_sales"]) assert.ok(key in payload, key);
  assert.doesNotMatch(JSON.stringify(payload), /cost|margin/i, "no cost or margin data");
  assert.deepEqual(mealPlanDiscountSummary(payload.meal_plan_sales), { discountKobo: "213000", mealsTotalKobo: "3130000", paidOrders: 3, ordersWithSwaps: 1, available: true }, "the admin summary reads the real payload");

  const list = (await db.query("select order_reference, meal_plan_name, has_allergies, meal_plan_substitution_count, total_count::int from public.list_admin_orders() order by order_reference")).rows;
  assert.deepEqual(list.map(({ order_reference, meal_plan_substitution_count }) => [order_reference, meal_plan_substitution_count]), [
    ["NUE-C11-CART", null], ["NUE-C11-LEGACY", null], ["NUE-C11-NOSWAP", 0], ["NUE-C11-SWAPS", 2], ["NUE-C11-UNPAID", 3],
  ]);
  assert.ok(list.every(({ total_count }) => total_count === 5));
  assert.deepEqual(list.filter((row) => hasAllergySwaps({ ...row, order_type: row.order_reference === "NUE-C11-CART" ? "cart" : "meal_plan" })).map(({ order_reference }) => order_reference), ["NUE-C11-SWAPS", "NUE-C11-UNPAID"]);
  assert.deepEqual((await db.query("select order_reference from public.list_admin_orders(p_order_type => 'cart')")).rows, [{ order_reference: "NUE-C11-CART" }], "filters still work");
});
