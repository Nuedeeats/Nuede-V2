import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyMealPlanDiscount,
  formatBasisPointsPercent,
  fullPriceMarginHint,
  marginBasisPoints,
} from "@nuede/domain/meal-plan-pricing";
import {
  groupedProductFormSchema,
  productFormSchema,
  variantFormSchema,
} from "@nuede/validation/catalog";
import {
  basisPointsToPercentInput,
  MEAL_PLAN_MAX_DISCOUNT_BPS,
  MEAL_PLAN_MAX_MARGIN_BPS,
  mealPlanPricingFormSchema,
  percentToBasisPoints,
} from "@nuede/validation/meal-plan-pricing";
import { mealSlotListSchema } from "@nuede/validation/meal-plans";

import {
  filterProducts,
  groupedProductFormToRecord,
  productFormToRecord,
  productToFormValues,
  variantFormToRecord,
  variantToFormValues,
} from "../apps/admin/src/features/catalog/utils/catalogUtils.js";
import {
  canManageMealPlanPricing,
  costFieldAccess,
  costInputToKobo,
  costKoboToInput,
  countCostGaps,
  countSlotGaps,
  hasCostGap,
  hasSlotGap,
  indexMealCosts,
  MEAL_COST_SELECT,
  mealCostErrorMessage,
  mealCostInsertRecord,
  mealCostUpdateRecord,
  mealCountPhrase,
  marginHintFromInputs,
  toggleMealSlot,
} from "../apps/admin/src/features/catalog/utils/mealCostUtils.js";
import {
  MEAL_PLAN_PRICING_SELECT,
  mealPlanPricingErrorMessage,
  mealPlanPricingExample,
  mealPlanPricingFormToRecord,
  mealPlanPricingToFormValues,
} from "../apps/admin/src/features/meal-plan-pricing/utils/mealPlanPricingUtils.js";

// Meal Plan v2, Cycle 7: admin data-entry controls (swap slots, cost prices,
// pricing settings). No customer-facing behaviour changes in this cycle.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

const IDS = {
  category: "10000000-0000-4000-8000-000000000001",
  rice: "71000000-0000-4000-8000-000000000001",
  salad: "71000000-0000-4000-8000-000000000002",
  bowl: "71000000-0000-4000-8000-000000000003",
  hiddenMeal: "71000000-0000-4000-8000-000000000004",
  bowlFish: "72000000-0000-4000-8000-000000000001",
  bowlChicken: "72000000-0000-4000-8000-000000000002",
  bowlHidden: "72000000-0000-4000-8000-000000000003",
};

const standardForm = Object.freeze({
  name: "Jollof rice", slug: "", categoryId: IDS.category, description: "", priceNgn: "6500",
  calories: "", protein: "", carbohydrates: "", fat: "", availability: "available", visibility: "shown",
  addonIds: [], allergens: [], allergensConfirmed: true,
});
const groupedForm = Object.freeze({
  name: "Protein bowl", slug: "", categoryId: IDS.category, description: "", availability: "unavailable",
  visibility: "shown", selectionMode: "required", defaultVariantId: "", addonIds: [], allergens: [], allergensConfirmed: false,
});
const variantForm = Object.freeze({
  name: "Fish", description: "", priceNgn: "3000", calories: "", protein: "", carbohydrates: "", fat: "",
  availability: "available", visibility: "shown", sortOrder: "10", allergens: ["fish"], allergensConfirmed: true,
});

/** A small admin catalog: available, hidden and grouped meals. */
function catalog() {
  return [
    { id: IDS.rice, name: "Jollof rice", product_type: "standard", status: "available", category_id: IDS.category, meal_slots: ["lunch", "dinner"], product_variants: [] },
    { id: IDS.salad, name: "Garden salad", product_type: "standard", status: "available", category_id: IDS.category, meal_slots: [], product_variants: [] },
    { id: IDS.hiddenMeal, name: "Hidden stew", product_type: "standard", status: "hidden", category_id: IDS.category, meal_slots: [], product_variants: [] },
    {
      id: IDS.bowl, name: "Protein bowl", product_type: "grouped", status: "available", category_id: IDS.category, meal_slots: ["lunch"],
      product_variants: [
        { id: IDS.bowlFish, status: "available", price_kobo: 300000 },
        { id: IDS.bowlChicken, status: "available", price_kobo: 320000 },
        { id: IDS.bowlHidden, status: "hidden", price_kobo: 310000 },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Percent ↔ basis points
// ---------------------------------------------------------------------------

test("percent text converts to exact basis points without float error", () => {
  const cases = [["0", 0], ["0.01", 1], ["7.5", 750], ["12.34", 1234], ["50", 5000], ["0.29", 29], ["0.57", 57], ["33.33", 3333]];
  for (const [text, bps] of cases) {
    assert.equal(percentToBasisPoints(text, { maxBps: MEAL_PLAN_MAX_DISCOUNT_BPS }), bps, text);
    assert.equal(percentToBasisPoints(basisPointsToPercentInput(bps)), bps, `round trip ${bps}`);
  }
  // 0.29 * 100 and 0.57 * 100 are 28.999… and 56.999… in floating point.
  assert.notEqual(Math.trunc(0.57 * 100), 57);
  assert.equal(percentToBasisPoints(" 12.30 "), 1230);
  assert.equal(percentToBasisPoints("90", { maxBps: MEAL_PLAN_MAX_MARGIN_BPS }), 9000);
});

test("percent conversion rejects 50.01, negatives, three decimals and junk", () => {
  assert.throws(() => percentToBasisPoints("50.01", { maxBps: MEAL_PLAN_MAX_DISCOUNT_BPS }), /50% or less/);
  assert.throws(() => percentToBasisPoints("90.01", { maxBps: MEAL_PLAN_MAX_MARGIN_BPS }), /90% or less/);
  for (const bad of ["-1", "12.345", "1.", ".5", "", "abc", "1e2", "5%", "1,5", null, undefined]) {
    assert.throws(() => percentToBasisPoints(bad), /two decimal places/, String(bad));
  }
  assert.throws(() => percentToBasisPoints("100.01"), /100% or less/);
});

test("basis points format back to the shortest exact percent text", () => {
  assert.deepEqual([0, 1, 10, 750, 1234, 5000, 9000].map(basisPointsToPercentInput), ["0", "0.01", "0.1", "7.5", "12.34", "50", "90"]);
  assert.throws(() => basisPointsToPercentInput(1.5));
  assert.throws(() => basisPointsToPercentInput(-1));
});

// ---------------------------------------------------------------------------
// Naira ↔ kobo for cost prices
// ---------------------------------------------------------------------------

test("cost prices convert between NGN text and integer kobo exactly", () => {
  assert.equal(costInputToKobo(""), null);
  assert.equal(costInputToKobo("   "), null);
  assert.equal(costInputToKobo("0"), 0);
  assert.equal(costInputToKobo("0.01"), 1);
  assert.equal(costInputToKobo("4200"), 420000);
  assert.equal(costInputToKobo("1234.5"), 123450);
  assert.equal(costInputToKobo("19.99"), 1999);
  assert.equal(costInputToKobo("90071992547409.91"), Number.MAX_SAFE_INTEGER);
  assert.throws(() => costInputToKobo("90071992547409.92"), /too large/);
  for (const bad of ["-1", "1.234", "abc", "1e3", "₦500"]) assert.throws(() => costInputToKobo(bad), bad);

  assert.equal(costKoboToInput(null), "");
  assert.equal(costKoboToInput(undefined), "");
  assert.equal(costKoboToInput(123450), "1234.50");
  assert.equal(costKoboToInput(Number.MAX_SAFE_INTEGER), "90071992547409.91");
  for (const kobo of [0, 1, 1999, 420000, 123456789]) assert.equal(costInputToKobo(costKoboToInput(kobo)), kobo);
});

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

test("catalog schemas accept meal slots and an optional cost, and enforce the slot subset", () => {
  const parsed = productFormSchema.parse({ ...standardForm, mealSlots: ["dinner", "lunch"], costNgn: "4200.50" });
  assert.deepEqual(parsed.mealSlots, ["dinner", "lunch"]);
  assert.equal(parsed.costNgn, "4200.50");
  // Older callers that omit the new fields still validate.
  assert.deepEqual(productFormSchema.parse(standardForm).mealSlots, []);
  assert.equal(productFormSchema.parse(standardForm).costNgn, "");

  assert.equal(productFormSchema.safeParse({ ...standardForm, mealSlots: ["brunch"] }).success, false);
  assert.equal(productFormSchema.safeParse({ ...standardForm, mealSlots: ["lunch", "lunch"] }).success, false);
  assert.equal(productFormSchema.safeParse({ ...standardForm, mealSlots: "lunch" }).success, false);
  assert.equal(productFormSchema.safeParse({ ...standardForm, costNgn: "-1" }).success, false);
  assert.equal(productFormSchema.safeParse({ ...standardForm, costNgn: "1.234" }).success, false);
  // A cost is allowed on a price-pending meal; the margin hint just waits for a price.
  assert.equal(productFormSchema.safeParse({ ...standardForm, priceNgn: "", availability: "price_pending", costNgn: "100" }).success, true);

  assert.deepEqual(groupedProductFormSchema.parse({ ...groupedForm, mealSlots: ["breakfast", "snack"] }).mealSlots, ["breakfast", "snack"]);
  assert.equal(groupedProductFormSchema.safeParse({ ...groupedForm, mealSlots: ["supper"] }).success, false);

  assert.equal(variantFormSchema.parse({ ...variantForm, costNgn: "2100" }).costNgn, "2100");
  assert.equal(variantFormSchema.safeParse({ ...variantForm, costNgn: "abc" }).success, false);

  assert.equal(mealSlotListSchema.safeParse(["breakfast", "lunch", "dinner", "snack"]).success, true);
  assert.equal(mealSlotListSchema.safeParse([]).success, true);
  assert.equal(mealSlotListSchema.safeParse(["Lunch"]).success, false);
});

test("pricing settings schema accepts the allowed ranges and rejects the rest", () => {
  const ok = (values) => mealPlanPricingFormSchema.safeParse(values).success;
  const base = { discountPercent: "10", minMarginPercent: "20", minPricePerMealNgn: "" };
  assert.equal(ok(base), true);
  assert.equal(ok({ ...base, discountPercent: "0", minMarginPercent: "0" }), true);
  assert.equal(ok({ ...base, discountPercent: "50", minMarginPercent: "90", minPricePerMealNgn: "3000.5" }), true);
  assert.equal(ok({ ...base, discountPercent: "12.34" }), true);

  assert.equal(ok({ ...base, discountPercent: "50.01" }), false);
  assert.equal(ok({ ...base, discountPercent: "-1" }), false);
  assert.equal(ok({ ...base, discountPercent: "1.234" }), false);
  assert.equal(ok({ ...base, discountPercent: "" }), false);
  assert.equal(ok({ ...base, minMarginPercent: "90.01" }), false);
  assert.equal(ok({ ...base, minMarginPercent: "abc" }), false);
  assert.equal(ok({ ...base, minPricePerMealNgn: "-5" }), false);
  assert.equal(ok({ ...base, minPricePerMealNgn: "1.001" }), false);
  assert.equal(ok({ ...base, minPricePerMealNgn: "90071992547409.92" }), false);
  assert.equal(ok({ ...base, updated_by: "someone" }), false, "unknown keys are rejected");
});

// ---------------------------------------------------------------------------
// Payload builders send only the intended columns
// ---------------------------------------------------------------------------

test("product, grouped and variant records carry slots where allowed and never a cost", () => {
  const record = productFormToRecord(productFormSchema.parse({ ...standardForm, mealSlots: ["snack", "breakfast"], costNgn: "4200" }));
  assert.deepEqual(record.meal_slots, ["breakfast", "snack"], "canonical slot order");
  assert.equal(Object.keys(record).some((key) => /cost/i.test(key)), false);

  const grouped = groupedProductFormToRecord({ ...groupedForm, mealSlots: ["dinner", "lunch"] });
  assert.deepEqual(grouped.meal_slots, ["lunch", "dinner"]);
  assert.equal(Object.keys(grouped).some((key) => /cost/i.test(key)), false);

  const variant = variantFormToRecord(variantFormSchema.parse({ ...variantForm, costNgn: "2100" }));
  assert.equal(Object.keys(variant).some((key) => /cost|meal_slots/i.test(key)), false, "options inherit slots and are costed separately");

  assert.deepEqual(productToFormValues({ meal_slots: ["dinner", "breakfast"], price_kobo: 650000 }, "", 420000).mealSlots, ["breakfast", "dinner"]);
  assert.equal(productToFormValues({ price_kobo: 650000 }, "", 420000).costNgn, "4200");
  assert.equal(productToFormValues(null).costNgn, "");
  assert.equal(variantToFormValues({ price_kobo: 300000, status: "available" }, 10, 123450).costNgn, "1234.50");
  assert.deepEqual(toggleMealSlot(["dinner"], "breakfast", true), ["breakfast", "dinner"]);
  assert.deepEqual(toggleMealSlot(["breakfast", "dinner"], "breakfast", false), ["dinner"]);
});

test("meal cost payloads hold exactly one target and only granted columns", () => {
  assert.deepEqual(mealCostInsertRecord({ productId: IDS.rice, costKobo: 420000 }), { product_id: IDS.rice, variant_id: null, cost_kobo: 420000 });
  assert.deepEqual(mealCostInsertRecord({ variantId: IDS.bowlFish, costKobo: 0 }), { product_id: null, variant_id: IDS.bowlFish, cost_kobo: 0 });
  assert.deepEqual(Object.keys(mealCostInsertRecord({ productId: IDS.rice, costKobo: 1 })).sort(), ["cost_kobo", "product_id", "variant_id"]);
  assert.deepEqual(mealCostUpdateRecord(999), { cost_kobo: 999 });

  assert.throws(() => mealCostInsertRecord({ productId: IDS.rice, variantId: IDS.bowlFish, costKobo: 1 }), /exactly one/);
  assert.throws(() => mealCostInsertRecord({ costKobo: 1 }), /exactly one/);
  for (const bad of [-1, 1.5, Number.NaN, "100", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => mealCostInsertRecord({ productId: IDS.rice, costKobo: bad }), String(bad));
    assert.throws(() => mealCostUpdateRecord(bad), String(bad));
  }
  assert.doesNotMatch(MEAL_COST_SELECT, /updated_by/);
});

test("pricing settings payload sends only the three rule columns, in exact units", () => {
  const record = mealPlanPricingFormToRecord({ discountPercent: "7.5", minMarginPercent: "12.34", minPricePerMealNgn: "3000.5" });
  assert.deepEqual(record, { discount_bps: 750, min_margin_bps: 1234, min_price_per_meal_kobo: 300050 });
  assert.equal(mealPlanPricingFormToRecord({ discountPercent: "0", minMarginPercent: "0", minPricePerMealNgn: "" }).min_price_per_meal_kobo, null);
  assert.throws(() => mealPlanPricingFormToRecord({ discountPercent: "50.01", minMarginPercent: "0", minPricePerMealNgn: "" }));

  assert.deepEqual(mealPlanPricingToFormValues({ discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: null }), { discountPercent: "10", minMarginPercent: "20", minPricePerMealNgn: "" });
  assert.deepEqual(mealPlanPricingToFormValues({ discount_bps: 1234, min_margin_bps: 0, min_price_per_meal_kobo: 300050 }), { discountPercent: "12.34", minMarginPercent: "0", minPricePerMealNgn: "3000.50" });
  assert.deepEqual(MEAL_PLAN_PRICING_SELECT.split(",").sort(), ["discount_bps", "min_margin_bps", "min_price_per_meal_kobo", "updated_at"]);
});

test("costs never appear in the product-list query or any storefront code", async () => {
  const api = await read("apps/admin/src/features/catalog/api/catalogApi.js");
  const productFields = api.slice(api.indexOf("const productFields"), api.indexOf('].join(",")'));
  assert.match(productFields, /"meal_slots"/, "slot tags travel with the product");
  assert.doesNotMatch(productFields, /cost|meal_costs/i, "the shared product query has no cost columns");
  const variantSelect = api.match(/\.select\("id,product_id,name,description,price_kobo[^"]*"\)/)[0];
  assert.doesNotMatch(variantSelect, /cost/i);
  // meal_costs is touched only by the dedicated cost functions.
  const costCalls = api.match(/from\("meal_costs"\)/g) || [];
  assert.equal(costCalls.length, 5, "list, find, delete, insert and update");
  assert.ok(api.indexOf('from("meal_costs")') > api.indexOf("export async function listMealCosts"));

  const pricingApi = await read("apps/admin/src/features/meal-plan-pricing/api/mealPlanPricingApi.js");
  assert.match(pricingApi, /\.update\(record\)/);
  assert.doesNotMatch(pricingApi, /updated_by|updatedBy/, "the trigger records the admin, never the browser");

  const offenders = [];
  /** Walks a directory tree collecting files that mention admin-only tables. */
  async function scan(directory) {
    for (const entry of await readdir(path.join(repositoryRoot, directory), { withFileTypes: true })) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory()) await scan(relative);
      else if (/\.(js|jsx|ts|mjs)$/.test(entry.name) && /meal_costs|meal_plan_pricing_settings|cost_kobo|min_margin_bps/.test(await read(relative))) offenders.push(relative);
    }
  }
  await scan("apps/storefront/src");
  await scan("supabase/functions");
  // Meal Plan v2 (Cycle 9): the server's shared quote loader is the one
  // Edge Function module allowed to read costs and margin rules; its public
  // output is checked key by key in verify-meal-plans-cycle9.test.js.
  const serverQuoteLoader = path.join("supabase", "functions", "_shared", "order", "mealPlanQuote.js");
  assert.deepEqual(offenders.filter((file) => file !== serverQuoteLoader), [], "no public code path reads cost or margin data");
});

// ---------------------------------------------------------------------------
// Margin hint (A4) and the settings example (A3)
// ---------------------------------------------------------------------------

test("margin hint uses (price − cost) ÷ price, rounded down, and warns when cost ≥ price", () => {
  assert.equal(marginBasisPoints(650000, 442000), 3200);
  assert.deepEqual(fullPriceMarginHint({ priceKobo: 650000, costKobo: 442000 }), { state: "ok", tone: "neutral", marginBps: 3200, message: "Margin at full price: 32%" });
  assert.equal(marginBasisPoints(300, 200), 3333, "33.333…% rounds down");
  assert.equal(marginBasisPoints(300, 100), 6666, "66.666…% rounds down, never up");
  assert.equal(marginBasisPoints(300, 400), -3334, "negative margins round toward minus infinity");
  assert.equal(marginBasisPoints(100, 0), 10000);
  assert.equal(marginBasisPoints(0, 0), null);
  assert.equal(marginBasisPoints(null, 100), null);

  const equal = fullPriceMarginHint({ priceKobo: 500000, costKobo: 500000 });
  assert.deepEqual([equal.state, equal.tone, equal.marginBps], ["at_or_above_price", "warning", 0]);
  assert.match(equal.message, /Margin at full price: 0%/);
  const above = fullPriceMarginHint({ priceKobo: 300, costKobo: 400 });
  assert.deepEqual([above.tone, above.message.startsWith("Margin at full price: -33.34%")], ["warning", true]);
  const free = fullPriceMarginHint({ priceKobo: 0, costKobo: 0 });
  assert.deepEqual([free.tone, free.marginBps], ["warning", null]);
  assert.equal(fullPriceMarginHint({ priceKobo: 650000, costKobo: null }).state, "no_cost");
  assert.equal(fullPriceMarginHint({ priceKobo: null, costKobo: 1000 }).state, "no_price");
  assert.throws(() => fullPriceMarginHint({ priceKobo: 1000, costKobo: -1 }));
  assert.throws(() => marginBasisPoints(1.5, 1));

  assert.equal(marginHintFromInputs({ priceNgn: "6500", costNgn: "4420" }).message, "Margin at full price: 32%");
  assert.equal(marginHintFromInputs({ priceNgn: "6500", costNgn: "6500" }).tone, "warning");
  assert.equal(marginHintFromInputs({ priceNgn: "6500", costNgn: "abc" }), null, "invalid input shows no hint");
  assert.equal(marginHintFromInputs({ priceNgn: "", costNgn: "100" }).state, "no_price");
  assert.deepEqual([0, 1, 750, 1234, 3200, -1234, -5].map(formatBasisPointsPercent), ["0%", "0.01%", "7.5%", "12.34%", "32%", "-12.34%", "-0.05%"]);
});

test("discount example rounds up to the naira and never exceeds the meals total", () => {
  assert.deepEqual(applyMealPlanDiscount({ mealsTotalKobo: 5_000_000, discountBps: 1000 }), { subtotalKobo: 4_500_000, discountKobo: 500_000 });
  assert.deepEqual(applyMealPlanDiscount({ mealsTotalKobo: 1_234_567, discountBps: 750 }), { subtotalKobo: 1_142_000, discountKobo: 92_567 });
  assert.deepEqual(applyMealPlanDiscount({ mealsTotalKobo: 5_000_000, discountBps: 0 }), { subtotalKobo: 5_000_000, discountKobo: 0 });
  assert.deepEqual(applyMealPlanDiscount({ mealsTotalKobo: 50, discountBps: 1 }), { subtotalKobo: 50, discountKobo: 0 }, "capped at the total");
  assert.throws(() => applyMealPlanDiscount({ mealsTotalKobo: 100, discountBps: 10001 }));

  const example = mealPlanPricingExample({ discountPercent: "10", minMarginPercent: "20", minPricePerMealNgn: "" });
  assert.deepEqual(example, { mealsTotalKobo: 5_000_000, subtotalKobo: 4_500_000, discountKobo: 500_000, marginRuleOn: true, minPricePerMealKobo: null });
  assert.equal(mealPlanPricingExample({ discountPercent: "60", minMarginPercent: "0", minPricePerMealNgn: "" }), null);
});

// ---------------------------------------------------------------------------
// Gaps view on the Menu page
// ---------------------------------------------------------------------------

test("gap checks apply to available meals only and cost grouped meals per option", () => {
  const products = catalog();
  const costIndex = indexMealCosts([
    { product_id: IDS.rice, variant_id: null, cost_kobo: 300000 },
    { product_id: null, variant_id: IDS.bowlFish, cost_kobo: 150000 },
    // A meal-level row on a grouped meal is ignored (Cycle 6 open question 2).
    { product_id: IDS.bowl, variant_id: null, cost_kobo: 1 },
  ]);
  const [rice, salad, hidden, bowl] = products;

  assert.equal(hasCostGap(rice, costIndex), false);
  assert.equal(hasCostGap(salad, costIndex), true);
  assert.equal(hasCostGap(hidden, costIndex), false, "hidden meals are not customer-visible");
  assert.equal(hasCostGap(bowl, costIndex), true, "the chicken option has no cost");
  assert.equal(hasCostGap(rice, null), null, "unknown when costs could not be loaded");
  assert.equal(hasSlotGap(salad), true);
  assert.equal(hasSlotGap(hidden), false);
  assert.equal(hasSlotGap(rice), false);
  assert.equal(hasSlotGap({ ...rice, meal_slots: undefined }), true);

  assert.equal(countCostGaps(products, costIndex), 2);
  assert.equal(countCostGaps(products, null), null);
  assert.equal(countSlotGaps(products), 1);
  assert.equal(`${mealCountPhrase(6)} no cost price`, "6 meals have no cost price");
  assert.equal(mealCountPhrase(1), "1 meal has");

  const fullyCosted = indexMealCosts([
    { product_id: IDS.salad, variant_id: null, cost_kobo: 1 },
    { product_id: null, variant_id: IDS.bowlFish, cost_kobo: 1 },
    { product_id: null, variant_id: IDS.bowlChicken, cost_kobo: 1 },
  ]);
  assert.equal(hasCostGap(bowl, fullyCosted), false, "hidden options don't need a cost");
  assert.equal(indexMealCosts(undefined), null);
});

test("the data-gap filter composes with the existing catalog filters", () => {
  const products = catalog();
  const costIndex = indexMealCosts([{ product_id: IDS.rice, variant_id: null, cost_kobo: 300000 }]);
  const base = { search: "", category: "all", status: "all", type: "all", allergens: "all" };
  const ids = (filters, options) => filterProducts(products, { ...base, ...filters }, options).map((product) => product.id);

  assert.deepEqual(ids({ gaps: "no_cost" }, { costIndex }), [IDS.salad, IDS.bowl]);
  assert.deepEqual(ids({ gaps: "no_slots" }, { costIndex }), [IDS.salad]);
  assert.deepEqual(ids({ gaps: "no_cost", type: "grouped" }, { costIndex }), [IDS.bowl]);
  assert.deepEqual(ids({ gaps: "no_cost" }), [], "no cost data, no false gaps");
  assert.equal(ids({}).length, 4, "the default shows every meal");
  // Existing two-argument callers keep working.
  assert.equal(filterProducts(products, base).length, 4);
});

// ---------------------------------------------------------------------------
// Roles, permission errors and wiring
// ---------------------------------------------------------------------------

test("cost and pricing editing follows A11 and handles permission errors gracefully", () => {
  assert.deepEqual(["owner", "admin", "editor", undefined].map(canManageMealPlanPricing), [true, true, false, false]);
  assert.equal(costFieldAccess({ canManage: true, costsQuery: { isPending: true, isSuccess: false } }), "loading");
  assert.equal(costFieldAccess({ canManage: true, costsQuery: { isPending: false, isSuccess: false } }), "unavailable");
  assert.equal(costFieldAccess({ canManage: false, costsQuery: { isPending: false, isSuccess: true } }), "read");
  assert.equal(costFieldAccess({ canManage: true, costsQuery: { isPending: false, isSuccess: true } }), "edit");

  assert.match(mealCostErrorMessage({ code: "23514", message: "Grouped meals are costed per option. Enter a cost for each option instead." }), /costed per option/);
  assert.match(mealCostErrorMessage({ code: "42501" }), /Only owners and administrators/);
  assert.match(mealCostErrorMessage({ code: "23505" }), /already exists/);
  assert.match(mealPlanPricingErrorMessage({ code: "PGRST116" }), /Only owners and administrators/);
  assert.match(mealPlanPricingErrorMessage({ code: "23514" }), /0–50%/);
});

test("editors, menu and settings page are wired to the new controls", async () => {
  const [standard, grouped, variant, slots, cost, page, filters, list, settings, panel, validationPackage, domainPackage] = await Promise.all([
    read("apps/admin/src/features/catalog/components/ProductEditorDialog.jsx"),
    read("apps/admin/src/features/catalog/components/GroupedProductEditorDialog.jsx"),
    read("apps/admin/src/features/catalog/components/VariantEditorDialog.jsx"),
    read("apps/admin/src/features/catalog/components/MealSlotFields.jsx"),
    read("apps/admin/src/features/catalog/components/CostPriceField.jsx"),
    read("apps/admin/src/pages/MenuPage.jsx"),
    read("apps/admin/src/features/catalog/components/ProductFilters.jsx"),
    read("apps/admin/src/features/catalog/components/ProductList.jsx"),
    read("apps/admin/src/pages/SettingsPage.jsx"),
    read("apps/admin/src/features/meal-plan-pricing/components/MealPlanPricingPanel.jsx"),
    read("packages/validation/package.json"),
    read("packages/domain/package.json"),
  ]);
  assert.match(standard, /<MealSlotFields/);
  assert.match(standard, /<CostPriceField/);
  assert.match(standard, /saveCostMutation\.mutateAsync\(\{ productId: saved\.id/);
  assert.match(grouped, /<MealSlotFields/);
  assert.doesNotMatch(grouped, /<CostPriceField/, "grouped meals are costed per option");
  assert.match(variant, /<CostPriceField/);
  assert.match(variant, /saveCostMutation\.mutateAsync\(\{ variantId: saved\.id/);
  assert.match(slots, /MEAL_SLOTS/);
  assert.match(slots, /Can be swapped into/);
  assert.match(slots, /Used when a customer&apos;s allergies require a swap\. Leave empty if this meal should never be used as a replacement\./);
  assert.match(cost, /Cost price \(NGN\)/);
  assert.match(page, /useMealCosts/);
  assert.match(page, /MealPlanDataGaps/);
  assert.doesNotMatch(page, /supabase\.from|\.from\("meal_costs"\)/);
  assert.match(filters, /dataGapFilterOptions/);
  assert.match(list, /No cost price/);
  assert.match(list, /No swap slots/);
  assert.match(settings, /<MealPlanPricingPanel \/>/);
  assert.match(panel, /Plan price = sum of the plan&apos;s meal prices minus this discount\./);
  assert.match(panel, /If the discount would push a plan below the minimum margin, the discount is automatically reduced for that plan\./);
  assert.match(panel, /The margin check needs a cost price for every meal in the plan\. Plans with missing costs get no discount\./);
  assert.match(panel, /zodResolver\(mealPlanPricingFormSchema\)/);
  assert.equal(JSON.parse(validationPackage).exports["./meal-plan-pricing"], "./src/mealPlanPricing.js");
  assert.equal(JSON.parse(domainPackage).exports["./meal-plan-pricing"], "./src/mealPlanPricing.js");
});
