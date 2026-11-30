import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { substitutePlanMeals } from "@nuede/domain/meal-plan-substitution";
import { checkoutSubmissionSchema } from "@nuede/validation/checkout";
import { mealPlanSelectionStorageV2Schema } from "@nuede/validation/meal-plan-quote";
import { ALLERGEN_KEYS, DIETITIAN_PHONE } from "@nuede/validation/meal-plans";

import { buildCheckoutSubmission, mealPlanOrderErrorAction } from "../apps/storefront/src/features/checkout/utils/checkoutModel.js";
import { MealPlanQuoteError, requestMealPlanQuotes } from "../apps/storefront/src/features/meal-plans/utils/mealPlanQuoteRequest.js";
import { quoteMealPlansMock } from "../apps/storefront/src/features/meal-plans/api/mockMealPlanQuote.js";
import {
  applyMealPlanSelectionChange,
  EMPTY_MEAL_PLAN_SELECTION,
  getStoredMealPlanSelection,
  MEAL_PLAN_SELECTION_STORAGE_KEY,
  normalizeMealPlanSelection,
  setStoredMealPlanSelection,
} from "../apps/storefront/src/features/meal-plans/storage/mealPlanSelectionStorage.js";
import { buildMealCatalog, previewPlanSubstitution, resolutionSummary, toCatalogProduct } from "../apps/storefront/src/features/meal-plans/utils/mealPlanCatalog.js";
import { getMealPlanCheckoutIssues, MEAL_PLAN_ISSUE, selectionPreferences } from "../apps/storefront/src/features/meal-plans/utils/mealPlanCheckout.js";
import { hydrateMealPlans, needsDietitian, normalizeMealPlanRow, recommendForAnswers } from "../apps/storefront/src/features/meal-plans/utils/mealPlanModel.js";
import {
  describeQuoteChange,
  diffMealPlanQuotes,
  normalizeQuoteResponse,
  parsePublicQuote,
  personalizePlan,
  priceCardModel,
  QUOTE_STATUS,
  quoteToSubstitution,
  swapLine,
  unresolvedMessage,
  unresolvedMessageWithContact,
} from "../apps/storefront/src/features/meal-plans/utils/mealPlanQuoteModel.js";
import { normalizeMenuProduct } from "../apps/storefront/src/features/menu/utils/menuModel.js";
import { buildMealPlanQuoteContext, PUBLIC_QUOTE_KEYS, quoteMealPlan, toPublicQuote } from "../supabase/functions/_shared/order/mealPlanQuote.js";

// Meal Plan v2, Cycle 10: storefront customer experience.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

/** Returns a deterministic UUID for a small number. */
const uuid = (prefix, number) => `${prefix}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const PLAN = uuid("80", 1);
const P = { oats: uuid("81", 1), yam: uuid("81", 2), creamy: uuid("81", 3), salad: uuid("81", 4), bowl: uuid("81", 5), fishWrap: uuid("81", 6) };
const V = { rice: uuid("82", 1), beans: uuid("82", 2) };

/**
 * One description of the catalog, converted to both the server's service-role
 * rows and the storefront's public menu rows, so the two sides see the same data.
 */
function catalogFixture() {
  const meals = [
    { id: P.oats, name: "Oat Bowl", type: "standard", price: 600_000, calories: 400, allergens: ["dairy"], slots: ["breakfast"], sort: 0 },
    { id: P.yam, name: "Yam Porridge", type: "standard", price: 550_000, calories: 420, allergens: [], slots: ["breakfast"], sort: 1 },
    { id: P.creamy, name: "Creamy Chicken", type: "standard", price: 1_200_000, calories: 700, allergens: ["dairy"], slots: ["lunch"], sort: 2 },
    { id: P.salad, name: "Chicken Salad Bowl", type: "standard", price: 1_100_000, calories: 650, allergens: [], slots: ["lunch"], sort: 3 },
    { id: P.fishWrap, name: "Fish Wrap", type: "standard", price: 1_050_000, calories: 560, allergens: ["fish", "gluten"], slots: ["lunch"], sort: 4 },
    {
      id: P.bowl, name: "Build a Bowl", type: "grouped", price: null, calories: null, allergens: [], slots: ["lunch"], sort: 5, defaultVariantId: V.rice,
      variants: [
        { id: V.rice, name: "Rice", price: 900_000, calories: 650, allergens: ["egg"], sort: 0 },
        { id: V.beans, name: "Beans", price: 850_000, calories: 600, allergens: [], sort: 1 },
      ],
    },
  ];
  return meals;
}

/** Converts fixture meals to public menu rows (the storefront query shape). */
function menuRows(meals) {
  return meals.map((meal) => ({
    id: meal.id, category_id: "c1", product_type: meal.type, name: meal.name, slug: meal.name.toLowerCase().replaceAll(" ", "-"), description: "",
    price_kobo: meal.price, calories: meal.calories, protein_g: null, carbohydrates_g: null, fat_g: null, image_path: null, status: meal.status ?? "available",
    requires_variant_selection: meal.type === "grouped", default_variant_id: meal.defaultVariantId ?? null, sort_order: meal.sort, updated_at: null,
    allergens: meal.allergens, allergens_confirmed: meal.confirmed ?? true, meal_slots: meal.slots,
    category: { id: "c1", name: "Mains", slug: "mains", is_enabled: true, sort_order: 0 },
    product_variants: (meal.variants ?? []).map((variant) => ({
      id: variant.id, product_id: meal.id, name: variant.name, description: "", price_kobo: variant.price, calories: variant.calories,
      protein_g: null, carbohydrates_g: null, fat_g: null, image_path: null, status: variant.status ?? "available", sort_order: variant.sort, updated_at: null,
      allergens: variant.allergens, allergens_confirmed: variant.confirmed ?? true,
    })),
    product_addon_assignments: [],
  }));
}

/** Converts fixture meals to the server quote loader's rows. */
function serverRows(meals, plan, settings = { discount_bps: 1000, min_margin_bps: 0, min_price_per_meal_kobo: null }) {
  return {
    plans: [{ id: plan.id, name: plan.name, status: plan.status, duration_days: plan.duration_days, included_slots: plan.included_slots }],
    items: plan.meal_plan_items.map((item) => ({ meal_plan_id: plan.id, ...item })),
    products: meals.map((meal) => ({
      id: meal.id, name: meal.name, product_type: meal.type, status: meal.status ?? "available", price_kobo: meal.price, calories: meal.calories,
      sort_order: meal.sort, default_variant_id: meal.defaultVariantId ?? null, allergens: meal.allergens, allergens_confirmed: meal.confirmed ?? true,
      meal_slots: meal.slots, category: { is_enabled: true },
    })),
    variants: meals.flatMap((meal) => (meal.variants ?? []).map((variant) => ({
      id: variant.id, product_id: meal.id, name: variant.name, status: variant.status ?? "available", price_kobo: variant.price, calories: variant.calories,
      sort_order: variant.sort, allergens: variant.allergens, allergens_confirmed: variant.confirmed ?? true,
    }))),
    costs: [],
    settings,
  };
}

/** A 2-day breakfast + lunch plan row (public meal_plans shape, no price). */
function planRow(items) {
  return {
    id: PLAN, slug: "nuede-lean", name: "Nuede Lean", tagline: "", description: "", image_path: null, duration_days: 2,
    included_slots: ["breakfast", "lunch"], goal_keys: ["lose_weight"], status: "available", sort_order: 1,
    meal_plan_items: items ?? [
      { day_number: 1, meal_slot: "breakfast", product_id: P.oats, variant_id: null },
      { day_number: 1, meal_slot: "lunch", product_id: P.creamy, variant_id: null },
      { day_number: 2, meal_slot: "breakfast", product_id: P.yam, variant_id: null },
      { day_number: 2, meal_slot: "lunch", product_id: P.bowl, variant_id: V.rice },
    ],
  };
}

const menu = (meals = catalogFixture()) => menuRows(meals).map((row) => normalizeMenuProduct(row));
const plans = (row = planRow(), products = menu()) => hydrateMealPlans([normalizeMealPlanRow(row)], products);

/** Runs the real server quote path on the same data. */
function serverQuote(meals, row, allergies, settings) {
  const context = buildMealPlanQuoteContext(serverRows(meals, row, settings));
  return toPublicQuote(quoteMealPlan(context, context.plans.get(row.id), allergies));
}

/** Seeded Mulberry32 PRNG (test-only). */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

test("the catalog mapper produces Cycle 8 CatalogProducts from menu rows, including grouped meals", () => {
  const rows = menuRows(catalogFixture());
  rows[0].meal_slots = ["snack", "breakfast", "brunch", "snack"];
  const products = rows.map((row) => normalizeMenuProduct(row));
  assert.deepEqual(products[0].mealSlots, ["breakfast", "snack"], "known slots only, canonical order");
  const oats = toCatalogProduct(products[0]);
  assert.deepEqual(oats, {
    id: P.oats, productType: "standard", status: "available", priceKobo: 600_000, allergens: ["dairy"], allergensConfirmed: true,
    mealSlots: ["breakfast", "snack"], calories: 400, sortOrder: 0, defaultVariantId: null, variants: [],
  });
  const bowl = toCatalogProduct(products.find((product) => product.id === P.bowl));
  assert.equal(bowl.productType, "grouped");
  assert.equal(bowl.priceKobo, null, "a grouped meal is priced per option, never by its display price");
  assert.equal(bowl.calories, null);
  assert.equal(bowl.defaultVariantId, V.rice);
  assert.deepEqual(bowl.variants[0], { id: V.rice, status: "available", priceKobo: 900_000, allergens: ["egg"], allergensConfirmed: true, calories: 650, sortOrder: 0 });
  const unconfirmed = toCatalogProduct(normalizeMenuProduct({ ...rows[1], allergens_confirmed: null, meal_slots: null, status: "price_pending" }));
  assert.equal(unconfirmed.allergensConfirmed, false);
  assert.deepEqual(unconfirmed.mealSlots, []);
  assert.equal(unconfirmed.status, "price_pending", "raw status kept so orderability matches the server");
  const catalog = buildMealCatalog(products);
  assert.ok(catalog instanceof Map);
  assert.equal(catalog.size, products.length);
  // The menu query reads the slot tags and both confirmation flags.
  return read("apps/storefront/src/features/menu/api/menuApi.js").then((api) => {
    assert.match(api, /"allergens", "allergens_confirmed", "meal_slots"/);
    assert.match(api, /product_variants![^"]*allergens,allergens_confirmed\)/);
  });
});

test("the local preview and the server quote agree on fixtures (same domain code)", () => {
  const meals = catalogFixture();
  const row = planRow();
  const [plan] = plans(row);
  const catalog = buildMealCatalog(menu(meals));
  for (const allergies of [[], ["dairy"], ["egg"], ["dairy", "egg"], ["dairy", "fish"], ["gluten"]]) {
    const preview = previewPlanSubstitution(plan, catalog, allergies);
    const quote = parsePublicQuote(serverQuote(meals, row, allergies));
    assert.ok(quote, `server quote parses for ${allergies}`);
    const server = quoteToSubstitution(quote);
    const strip = (items) => items.map(({ dayNumber, mealSlot, productId, variantId, replaced, reasonAllergens }) => ({ dayNumber, mealSlot, productId, variantId, replaced: replaced ? { ...replaced } : null, reasonAllergens: [...reasonAllergens] }));
    assert.deepEqual(strip(preview.items), strip(server.items), `items for ${allergies}`);
    assert.deepEqual(preview.unresolved.map((slot) => ({ ...slot, allergens: [...slot.allergens] })), server.unresolved.map((slot) => ({ ...slot, allergens: [...slot.allergens] })));
    assert.deepEqual([...preview.planAllergens], [...server.planAllergens]);
    assert.equal(preview.substitutionCount, server.substitutionCount);
  }
  // Dairy: day 1 oats → yam; Creamy Chicken → Chicken Salad Bowl. Egg: the bowl keeps its Beans option.
  const dairy = previewPlanSubstitution(plan, catalog, ["dairy"]);
  assert.deepEqual(dairy.items.filter((item) => item.replaced).map((item) => item.productId), [P.yam, P.salad]);
  assert.equal(previewPlanSubstitution(plan, catalog, ["egg"]).items[3].variantId, V.beans);
});

test("random catalogs: the browser catalog swaps exactly like the server catalog (400 seeded cases)", () => {
  const random = mulberry32(20261130);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const subset = (list, chance) => list.filter(() => random() < chance);
  let swaps = 0;
  let unresolved = 0;
  for (let run = 0; run < 400; run += 1) {
    const meals = Array.from({ length: 4 + Math.floor(random() * 8) }, (_, index) => {
      const grouped = random() < 0.3;
      const status = pick(["available", "available", "available", "sold_out", "price_pending", "unavailable"]);
      return {
        id: uuid("90", run * 100 + index), name: `Meal ${index}`, type: grouped ? "grouped" : "standard", status,
        price: grouped ? null : (random() < 0.9 ? 100_000 + Math.floor(random() * 50) * 10_000 : null), calories: random() < 0.8 ? 300 + Math.floor(random() * 500) : null,
        allergens: subset(ALLERGEN_KEYS.slice(0, 5), 0.25), confirmed: random() < 0.85, slots: subset(["breakfast", "lunch", "dinner"], 0.5), sort: Math.floor(random() * 4),
        defaultVariantId: null,
        variants: grouped ? Array.from({ length: 1 + Math.floor(random() * 3) }, (__, variantIndex) => ({
          id: uuid("91", run * 100 + index * 10 + variantIndex), name: `Option ${variantIndex}`, status: pick(["available", "available", "sold_out", "unavailable"]),
          price: random() < 0.9 ? 80_000 + Math.floor(random() * 50) * 10_000 : null, calories: random() < 0.8 ? 300 + Math.floor(random() * 500) : null,
          allergens: subset(ALLERGEN_KEYS.slice(0, 5), 0.25), confirmed: random() < 0.85, sort: variantIndex,
        })) : [],
      };
    });
    for (const meal of meals) if (meal.type === "grouped" && random() < 0.5) meal.defaultVariantId = pick(meal.variants).id;
    const slots = ["breakfast", "lunch", "dinner"];
    const items = [1, 2].flatMap((day) => slots.map((slot) => {
      const meal = pick(meals);
      return { day_number: day, meal_slot: slot, product_id: meal.id, variant_id: meal.type === "grouped" ? pick(meal.variants).id : null };
    }));
    const row = { ...planRow(items), id: uuid("92", run), included_slots: slots };
    const allergies = subset(ALLERGEN_KEYS.slice(0, 5), 0.3);
    const products = menu(meals);
    const [plan] = hydrateMealPlans([normalizeMealPlanRow(row)], products);
    const browser = previewPlanSubstitution(plan, buildMealCatalog(products), allergies);
    const context = buildMealPlanQuoteContext(serverRows(meals, row));
    const server = substitutePlanMeals({ items: plan.items, catalog: context.catalog, allergies });
    assert.deepEqual(JSON.parse(JSON.stringify(browser)), JSON.parse(JSON.stringify(server)), `run ${run}`);
    swaps += browser.substitutionCount;
    unresolved += browser.unresolved.length;
  }
  assert.ok(swaps > 100 && unresolved > 50, `the generator exercised swaps (${swaps}) and unresolved slots (${unresolved})`);
});

test("the price card hides a zero discount and formats values with formatKobo", () => {
  const quote = parsePublicQuote(serverQuote(catalogFixture(), planRow(), []));
  assert.equal(quote.mealsTotalKobo, 3_250_000);
  const card = priceCardModel(quote);
  assert.deepEqual({ ...card }, { mealsTotal: "₦32,500", showDiscount: true, discount: "−₦3,250", discountPercent: "10%", planPrice: "₦29,250", saving: "Save ₦3,250" });
  const none = priceCardModel(parsePublicQuote(serverQuote(catalogFixture(), planRow(), [], { discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null })));
  assert.equal(none.showDiscount, false);
  assert.equal(none.discount, "");
  assert.equal(none.saving, "");
  assert.equal(none.planPrice, "₦32,500");
  const odd = priceCardModel({ mealsTotalKobo: 1_234_567, discountKobo: 92_567, subtotalKobo: 1_142_000, appliedDiscountBps: 749 });
  assert.equal(odd.discountPercent, "7.49%");
  assert.equal(odd.mealsTotal, "₦12,345.67");
});

test("quote responses are validated: per-plan errors, malformed entries and unknown keys", () => {
  const good = serverQuote(catalogFixture(), planRow(), ["dairy"]);
  assert.deepEqual(Object.keys(good).sort(), [...PUBLIC_QUOTE_KEYS].sort());
  const hidden = uuid("80", 9);
  const missing = uuid("80", 8);
  const leaky = { ...good, id: uuid("80", 7), costTotalKobo: 1, flags: ["cost_missing"], marginChecked: true };
  const broken = { ...good, id: uuid("80", 6), subtotalKobo: good.subtotalKobo + 1 };
  const result = normalizeQuoteResponse({ quotes: [good, { id: hidden, error: "MEAL_PLAN_NOT_AVAILABLE" }, leaky, broken] }, [PLAN, hidden, leaky.id, broken.id, missing]);
  assert.equal(result.get(PLAN).status, QUOTE_STATUS.ok);
  assert.deepEqual(result.get(hidden), { status: QUOTE_STATUS.error, code: "MEAL_PLAN_NOT_AVAILABLE" });
  assert.deepEqual(Object.keys(result.get(leaky.id).quote).sort(), [...PUBLIC_QUOTE_KEYS].sort(), "unknown keys are never copied");
  assert.equal(result.get(broken.id).status, QUOTE_STATUS.error, "a breakdown that doesn't add up is never shown");
  assert.equal(result.get(missing).status, QUOTE_STATUS.error);
  for (const bad of [{ ...good, quoteSignature: "XYZ" }, { ...good, mealsTotalKobo: 1.5 }, { ...good, appliedDiscountBps: 10_001 }, { ...good, planAllergens: ["milk"] }, { ...good, schedule: [{ ...good.schedule[0], mealSlot: "brunch" }] }, { ...good, unresolved: null }]) {
    assert.equal(parsePublicQuote(bad), null);
  }
});

test("the quote API sends only plan IDs and allergies, batches by ten and maps failures", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => uuid("83", index + 1));
  const calls = [];
  const result = await requestMealPlanQuotes({ mealPlanIds: ids, allergies: ["dairy"] }, async (body) => { calls.push(body); return { data: { quotes: body.mealPlanIds.map((id) => ({ id, error: "MEAL_PLAN_NOT_AVAILABLE" })) }, error: null }; });
  assert.deepEqual(calls.map((body) => body.mealPlanIds.length), [10, 2]);
  assert.deepEqual(Object.keys(calls[0]).sort(), ["allergies", "mealPlanIds"]);
  assert.equal(result.size, 12);
  const rateLimited = { context: new Response(JSON.stringify({ error: { code: "RATE_LIMITED" } }), { status: 429 }) };
  await assert.rejects(() => requestMealPlanQuotes({ mealPlanIds: [PLAN], allergies: [] }, async () => ({ data: null, error: rateLimited })), (error) => error instanceof MealPlanQuoteError && error.code === "RATE_LIMITED");
  await assert.rejects(() => requestMealPlanQuotes({ mealPlanIds: ["not-a-uuid"], allergies: [] }, async () => ({ data: {}, error: null })));
  const api = await read("apps/storefront/src/features/meal-plans/api/mealPlanQuoteApi.js");
  assert.ok(api.includes(`functions.invoke("quote-meal-plan", { body })`), "through the Supabase Functions client");
});

test("the mock quote (no backend) renders the public shape with the shared engine", async () => {
  const products = menu();
  const [plan] = plans();
  const { quotes } = await quoteMealPlansMock({ mealPlanIds: [PLAN, uuid("80", 9)], allergies: ["dairy"] }, { plans: [plan], products, rules: { discountBps: 1000, minPricePerMealKobo: null } });
  const parsed = parsePublicQuote(quotes[0]);
  assert.ok(parsed);
  assert.deepEqual(parsed, parsePublicQuote(serverQuote(catalogFixture(), planRow(), ["dairy"])), "same result as the server when no margin rule applies");
  assert.deepEqual(quotes[1], { id: uuid("80", 9), error: "MEAL_PLAN_NOT_AVAILABLE" });
});

test("selection storage v2 stores the quote signature and migrates version 1 without crashing", () => {
  const v1 = { version: 1, mealPlanId: PLAN, startDate: "2026-12-03", goal: "lose_weight", allergies: ["dairy"], otherAllergies: "", allergyAcknowledged: false };
  const migrated = normalizeMealPlanSelection(v1);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.quoteSignature, null, "migrated selections are re-quoted before ordering");
  assert.equal(migrated.mealPlanId, PLAN);
  assert.equal(mealPlanSelectionStorageV2Schema.safeParse(migrated).success, true);
  const v2 = { ...migrated, quoteSignature: "0a1b2c3d" };
  assert.equal(normalizeMealPlanSelection(v2).quoteSignature, "0a1b2c3d");
  for (const invalid of [{ ...v2, quoteSignature: "0A1B2C3D" }, { ...v2, quoteSignature: "short" }, { ...v1, quoteSignature: "0a1b2c3d" }, { ...v2, version: 1 }, { ...v2, priceKobo: 1 }]) {
    assert.equal(normalizeMealPlanSelection(invalid), EMPTY_MEAL_PLAN_SELECTION, JSON.stringify(invalid).slice(0, 80));
  }
  const values = new Map([[MEAL_PLAN_SELECTION_STORAGE_KEY, JSON.stringify(v1)]]);
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  assert.equal(getStoredMealPlanSelection(storage).quoteSignature, null);
  assert.equal(setStoredMealPlanSelection(v2, storage), true);
  assert.equal(JSON.parse(values.get(MEAL_PLAN_SELECTION_STORAGE_KEY)).quoteSignature, "0a1b2c3d");
  // The signature belongs to one plan and one set of selected allergens.
  assert.equal(applyMealPlanSelectionChange(v2, { allergies: ["dairy", "egg"] }).quoteSignature, null);
  assert.equal(applyMealPlanSelectionChange(v2, { mealPlanId: uuid("80", 2) }).quoteSignature, null);
  assert.equal(applyMealPlanSelectionChange(v2, { startDate: "2026-12-05" }).quoteSignature, "0a1b2c3d");
  assert.equal(applyMealPlanSelectionChange(v2, { otherAllergies: "kiwi" }).quoteSignature, "0a1b2c3d", "other allergies don't change the quote");
  assert.equal(applyMealPlanSelectionChange(v2, { mealPlanId: uuid("80", 2), allergies: [], quoteSignature: "ffffffff" }).quoteSignature, "ffffffff");
  assert.equal(applyMealPlanSelectionChange(v2, { quoteSignature: "nope" }), v2, "an invalid signature never wipes good answers");
});

test("the checkout submission includes the confirmed quote signature", () => {
  const selection = normalizeMealPlanSelection({ version: 2, mealPlanId: PLAN, startDate: "2026-12-03", goal: null, allergies: ["dairy"], otherAllergies: "", allergyAcknowledged: false, quoteSignature: "0a1b2c3d" });
  const customer = { fullName: "Ada Obi", phone: "08030000000", email: "", address: "12 Example Street, Abuja", landmark: "" };
  const contract = buildCheckoutSubmission({ source: "meal-plan", customer, deliveryZoneId: uuid("84", 1), paymentMethod: "whatsapp", mealPlanId: selection.mealPlanId, startDate: selection.startDate, preferences: selectionPreferences(selection), quoteSignature: selection.quoteSignature });
  assert.equal(contract.quoteSignature, "0a1b2c3d");
  assert.equal(checkoutSubmissionSchema.safeParse(contract).success, true);
  assert.throws(() => buildCheckoutSubmission({ source: "meal-plan", customer, deliveryZoneId: uuid("84", 1), paymentMethod: "whatsapp", mealPlanId: PLAN, startDate: "2026-12-03", preferences: selectionPreferences(selection), quoteSignature: null }));
  assert.equal(buildCheckoutSubmission({ source: "cart", customer, deliveryZoneId: uuid("84", 1), paymentMethod: "whatsapp", cartItems: [{ productId: P.oats, variantId: null, addonIds: [], quantity: 1 }] }).quoteSignature, undefined, "cart orders are unchanged");
});

test("the checkout model handles MEAL_PLAN_QUOTE_CHANGED and MEAL_PLAN_NO_SAFE_ALTERNATIVE", () => {
  const fresh = serverQuote(catalogFixture(), planRow(), ["dairy"]);
  const changed = mealPlanOrderErrorAction({ code: "MEAL_PLAN_QUOTE_CHANGED", details: [{ path: "quoteSignature", message: "Changed", quote: fresh }] });
  assert.equal(changed.kind, "quote_changed");
  assert.equal(changed.quote, fresh);
  assert.deepEqual(mealPlanOrderErrorAction({ code: "MEAL_PLAN_QUOTE_CHANGED", details: null }), { kind: "quote_changed", quote: null });
  const blocked = mealPlanOrderErrorAction({ code: "MEAL_PLAN_NO_SAFE_ALTERNATIVE", details: [
    { path: "preferences.allergies", message: "x", dayNumber: 3, mealSlot: "breakfast", reason: "allergen", allergens: ["dairy"] },
    { path: "x", message: "bad", dayNumber: 0, mealSlot: "breakfast" },
  ] });
  assert.equal(blocked.kind, "no_safe_alternative");
  assert.deepEqual(blocked.unresolved.map((slot) => ({ ...slot, allergens: [...slot.allergens] })), [{ dayNumber: 3, mealSlot: "breakfast", reason: "allergen", allergens: ["dairy"] }]);
  assert.equal(unresolvedMessageWithContact(blocked.unresolved), `We can't make Day 3 breakfast safe for a dairy allergy. Please speak to our dietitian on ${DIETITIAN_PHONE}.`);
  assert.equal(mealPlanOrderErrorAction({ code: "DELIVERY_ZONE_UNAVAILABLE" }), null, "existing error paths are unchanged");
});

test("unresolved slots, changed quotes and quote errors block checkout with clear copy", () => {
  const [plan] = plans();
  const range = { today: "2026-11-30", min: "2026-12-01", max: "2026-12-30" };
  const selection = { mealPlanId: PLAN, startDate: "2026-12-03", allergies: ["dairy", "fish"], otherAllergies: "", allergyAcknowledged: false };
  // No safe lunch for dairy + fish: the salad is gone and the bowl is not tagged for swaps.
  const meals = catalogFixture().filter((meal) => meal.id !== P.salad).map((meal) => (meal.id === P.bowl ? { ...meal, slots: [] } : meal));
  const blockedQuote = parsePublicQuote(serverQuote(meals, planRow(), ["dairy", "fish"]));
  assert.ok(blockedQuote.unresolved.length > 0);
  const codes = (quote) => getMealPlanCheckoutIssues({ selection, plan, range, quote }).map((issue) => issue.code);
  assert.deepEqual(codes({ status: QUOTE_STATUS.ok, quote: blockedQuote }), [MEAL_PLAN_ISSUE.noSafeAlternative]);
  const message = getMealPlanCheckoutIssues({ selection, plan, range, quote: { status: QUOTE_STATUS.ok, quote: blockedQuote } })[0].message;
  assert.match(message, /Day 1 lunch/);
  assert.ok(message.includes(DIETITIAN_PHONE));
  const okQuote = parsePublicQuote(serverQuote(catalogFixture(), planRow(), ["dairy"]));
  assert.deepEqual(codes({ status: QUOTE_STATUS.ok, quote: okQuote }), []);
  assert.deepEqual(codes({ status: "changed", quote: okQuote }), [MEAL_PLAN_ISSUE.quoteChanged]);
  assert.deepEqual(codes({ status: QUOTE_STATUS.error, code: "MEAL_PLAN_QUOTE_FAILED" }), [MEAL_PLAN_ISSUE.quoteUnavailable]);
  assert.deepEqual(codes({ status: QUOTE_STATUS.error, code: "MEAL_PLAN_MEAL_UNAVAILABLE" }), [MEAL_PLAN_ISSUE.mealUnavailable]);
  assert.deepEqual(codes({ status: QUOTE_STATUS.loading }), []);
  assert.deepEqual(getMealPlanCheckoutIssues({ selection: { ...selection, otherAllergies: "kiwi" }, plan, range, quote: { status: QUOTE_STATUS.ok, quote: okQuote } }).map((issue) => issue.code), [MEAL_PLAN_ISSUE.acknowledgement], "only other allergies need the tick (A9)");
});

test("unresolved copy names each day, slot and allergen", () => {
  assert.equal(unresolvedMessage([]), "");
  assert.equal(unresolvedMessage([{ dayNumber: 3, mealSlot: "breakfast", reason: "allergen", allergens: ["dairy"] }]), "We can't make Day 3 breakfast safe for a dairy allergy.");
  assert.equal(unresolvedMessage([{ dayNumber: 1, mealSlot: "lunch", reason: "allergen", allergens: ["dairy", "egg"] }]), "We can't make Day 1 lunch safe for allergies to dairy and eggs.");
  assert.match(unresolvedMessage([{ dayNumber: 2, mealSlot: "dinner", reason: "unconfirmed", allergens: [] }]), /isn't confirmed yet/);
  assert.equal(unresolvedMessage([
    { dayNumber: 1, mealSlot: "lunch", reason: "allergen", allergens: ["dairy"] },
    { dayNumber: 2, mealSlot: "snack", reason: "unconfirmed", allergens: [] },
  ]), "We can't make Day 1 lunch (dairy) and Day 2 snack (allergen information not confirmed) safe for your allergies.");
});

test("the personalised plan marks swaps with text and derives allergens after swaps", () => {
  const products = menu();
  const [plan] = plans(planRow(), products);
  const quote = parsePublicQuote(serverQuote(catalogFixture(), planRow(), ["dairy"]));
  const personal = personalizePlan(plan, products, quoteToSubstitution(quote));
  const lunch = personal.days[0].meals.find((meal) => meal.mealSlot === "lunch");
  assert.equal(lunch.name, "Chicken Salad Bowl");
  assert.equal(swapLine(lunch.swap), "Replaces Creamy Chicken · contains dairy");
  assert.equal(personal.substitutionCount, 2);
  assert.equal(personal.allergens.includes("dairy"), false, "selected allergens are gone after swaps");
  assert.equal(personal.days[1].meals[0].swap, null);
  assert.equal(personal.isOrderable, true, "swapped meals are orderable");
  const none = personalizePlan(plan, products, null);
  assert.equal(none.substitutionCount, 0);
  const schedule = read("apps/storefront/src/features/meal-plans/components/PlanSchedule.jsx");
  return schedule.then((source) => {
    assert.match(source, /<ArrowLeftRight[^>]*\/>Swapped<\/span>/, "the badge has a text label, not colour alone");
    assert.match(source, /unresolvedLine\(meal\.unresolved\)/);
  });
});

test("quote changes list the old and new price and the changed meals", () => {
  const products = menu();
  const before = parsePublicQuote(serverQuote(catalogFixture(), planRow(), ["dairy"]));
  const meals = catalogFixture().map((meal) => (meal.id === P.salad ? { ...meal, status: "sold_out" } : meal));
  const after = parsePublicQuote(serverQuote(meals, planRow(), ["dairy"]));
  const change = diffMealPlanQuotes(before, after);
  assert.equal(change.priceChanged, true);
  assert.deepEqual(describeQuoteChange(change, products).map(({ slot, before: was, after: now }) => [slot, was, now]), [["Day 1 lunch", "Chicken Salad Bowl", "Build a Bowl – Rice"]], "the grouped meal's default option is preferred");
  assert.deepEqual(diffMealPlanQuotes(null, after).changedSlots, [], "unknown earlier quote: show the new breakdown only");
  assert.equal(diffMealPlanQuotes(before, before).priceChanged, false);
});

test("the recommendation uses the swap resolution", () => {
  const products = menu();
  const catalog = buildMealCatalog(products);
  const [lean] = plans(planRow(), products);
  const buildRow = { ...planRow([1, 2].flatMap((day) => [{ day_number: day, meal_slot: "breakfast", product_id: P.yam, variant_id: null }, { day_number: day, meal_slot: "lunch", product_id: P.salad, variant_id: null }])), id: uuid("80", 2), slug: "nuede-build", name: "Nuede Build", goal_keys: ["build_muscle"], sort_order: 2 };
  const [build] = hydrateMealPlans([normalizeMealPlanRow(buildRow)], products);
  const resolutions = (allergies) => new Map([lean, build].map((plan) => [plan.id, resolutionSummary(previewPlanSubstitution(plan, catalog, allergies))]));
  const dairy = recommendForAnswers([lean, build], { goal: "lose_weight", allergies: ["dairy"] }, resolutions(["dairy"]));
  assert.equal(dairy.recommended.id, lean.id, "a plan with safe swaps stays recommendable for its goal");
  assert.equal(dairy.reason, "Matches your goal: Lose weight or get leaner · Adjusted for your allergies (2 meals swapped)");
  assert.equal(dairy.allPlansConflict, false);
  assert.equal(needsDietitian(dairy), false);
  // Without the preview, the pre-v2 rule would never recommend Lean for dairy.
  assert.equal(recommendForAnswers([lean, build], { goal: "lose_weight", allergies: ["dairy"] }).recommended.id, build.id);
  const noSafeLunch = menu(catalogFixture().filter((meal) => meal.id !== P.salad).map((meal) => (meal.id === P.bowl ? { ...meal, slots: [] } : meal)));
  const strict = buildMealCatalog(noSafeLunch);
  const [leanStrict, buildStrict] = hydrateMealPlans([normalizeMealPlanRow(planRow()), normalizeMealPlanRow({ ...planRow(), id: uuid("80", 3), slug: "x", sort_order: 3 })], noSafeLunch);
  const unresolvable = recommendForAnswers([leanStrict, buildStrict], { goal: null, allergies: ["dairy", "fish"] }, new Map([leanStrict, buildStrict].map((plan) => [plan.id, resolutionSummary(previewPlanSubstitution(plan, strict, ["dairy", "fish"]))])));
  assert.equal(unresolvable.recommended, null);
  assert.equal(unresolvable.allPlansUnresolvable, true);
  assert.equal(needsDietitian(unresolvable), true);
});

/** Returns every source file under a directory. */
async function walk(relativeDirectory) {
  const entries = await readdir(path.join(repositoryRoot, relativeDirectory), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(relativePath)));
    else if (/\.(jsx?|mjs)$/.test(entry.name)) files.push(relativePath.replaceAll("\\", "/"));
  }
  return files;
}

test("no storefront code reads the fixed plan price or any cost or margin data", async () => {
  for (const file of await walk("apps/storefront/src")) {
    const source = await read(file);
    assert.doesNotMatch(source, /plan\.priceKobo|livePlan\.priceKobo|selectedPlan\?\.priceKobo/, file);
    // The mock runs the shared engine in preview mode: no costs and the margin rule off.
    const checked = file.endsWith("api/mockMealPlanQuote.js") ? source.replace("minMarginBps: 0", "") : source;
    assert.doesNotMatch(checked, /meal_costs|cost_kobo|costTotal|min_margin|minMargin|marginChecked|pricing_flags|pricingFlags|meal_plan_pricing_settings/, file);
  }
  const api = await read("apps/storefront/src/features/meal-plans/api/mealPlansApi.js");
  assert.doesNotMatch(api.replace(/\/\/.*$/gm, ""), /price_kobo/, "the plan query no longer selects price_kobo");
  const build = await read("scripts/build-storefront.mjs");
  assert.doesNotMatch(build, /plan\.priceKobo/);
});

test("the quote hook, pages and accessibility follow the spec", async () => {
  const hook = await read("apps/storefront/src/features/meal-plans/hooks/useMealPlanQuotes.js");
  assert.match(hook, /MEAL_PLAN_QUOTE_DEBOUNCE_MS = 300/);
  assert.match(hook, /placeholderData: keepPreviousData/);
  assert.match(hook, /retry: 1/);
  assert.match(hook, /refetchOnWindowFocus: true/);
  assert.match(hook, /\[\.\.\.planIds\]\.sort\(\)/);
  const list = await read("apps/storefront/src/pages/MealPlansPage.jsx");
  assert.match(list, /useMealPlanQuotes\(planIds, noAllergies\)/, "one batch call with no allergies");
  const price = await read("apps/storefront/src/features/meal-plans/components/PlanPrice.jsx");
  assert.match(price, /Price unavailable/);
  assert.match(price, /<s className/);
  assert.match(price, /animate-pulse/);
  const detail = await read("apps/storefront/src/pages/MealPlanDetailPage.jsx");
  assert.match(detail, /role="status" aria-live="polite"/);
  assert.match(detail, /<UnresolvedSlotsAlert/);
  assert.match(detail, /disabled=\{Boolean\(blockedReason\)\} aria-describedby/);
  assert.match(detail, /quoteSignature: serverQuote\.quoteSignature/);
  assert.match(detail, /note=\{kitchenCrossContactNote\}/);
  assert.doesNotMatch(detail, /meals can't be swapped/);
  const alert = await read("apps/storefront/src/features/meal-plans/components/UnresolvedSlotsAlert.jsx");
  assert.match(alert, /role="alert"/);
  assert.match(alert, /DIETITIAN_PHONE/);
  const section = await read("apps/storefront/src/features/checkout/components/MealPlanCheckoutSection.jsx");
  assert.match(section, /Confirm the updated plan/);
  assert.match(section, /aria-live="polite"/);
  const copy = await read("apps/storefront/src/features/meal-plans/config/mealPlanCopy.js");
  assert.match(copy, /NEEDS CLIENT APPROVAL/);
  const content = await read("apps/storefront/src/features/content/config/storefrontContent.js");
  assert.match(content, /NEEDS CLIENT APPROVAL/);
  assert.doesNotMatch(content, /meals can't be swapped/);
});
