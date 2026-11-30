import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkoutSubmissionSchema } from "@nuede/validation/checkout";
import { mealPlanQuoteRequestSchema } from "@nuede/validation/meal-plan-quote";
import { createAuthoritativeOrder } from "../supabase/functions/_shared/order/engine.js";
import { OrderError, publicErrorBody } from "../supabase/functions/_shared/order/errors.js";
import { resolveFixedMealPlan, validateMealPlanContext } from "../supabase/functions/_shared/order/mealPlan.js";
import {
  buildMealPlanQuoteContext,
  loadMealPlanQuoteContext,
  PUBLIC_QUOTE_KEYS,
  quoteMealPlan,
  toPublicQuote,
} from "../supabase/functions/_shared/order/mealPlanQuote.js";
import { persistenceItems } from "../supabase/functions/_shared/order/persistence.js";
import { buildOrderSnapshot } from "../supabase/functions/_shared/order/snapshots.js";
import { RATE_LIMITS } from "../supabase/functions/_shared/rateLimit.js";
import { buildWhatsappMessage } from "../supabase/functions/_shared/whatsapp.js";
import { handleQuoteMealPlanRequest, quoteMealPlans } from "../supabase/functions/quote-meal-plan/handler.js";

// Meal Plan v2, Cycle 9: the server quote endpoint and order engine. Every
// order test runs the real pipeline (quote → swap → price → signature →
// catalog checks → snapshot) on in-memory rows; only I/O is injected.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

const IDs = Object.freeze({
  plan: "69000000-0000-4000-8000-000000000001",
  stewPlan: "69000000-0000-4000-8000-000000000002",
  platterPlan: "69000000-0000-4000-8000-000000000003",
  hiddenPlan: "69000000-0000-4000-8000-000000000004",
  unknownPlan: "69000000-0000-4000-8000-000000000005",
  soldOutPlan: "69000000-0000-4000-8000-000000000006",
  creamy: "29000000-0000-4000-8000-000000000001",
  salad: "29000000-0000-4000-8000-000000000002",
  wrap: "29000000-0000-4000-8000-000000000003",
  stew: "29000000-0000-4000-8000-000000000004",
  bowl: "29000000-0000-4000-8000-000000000005",
  platter: "29000000-0000-4000-8000-000000000006",
  rice: "39000000-0000-4000-8000-000000000001",
  beans: "39000000-0000-4000-8000-000000000002",
  zone: "59000000-0000-4000-8000-000000000001",
});

// 2 December 2026, 09:00 in Africa/Lagos: 3 December is a valid start date.
const NOW = new Date("2026-12-02T08:00:00Z");
const START = "2026-12-03";
const STALE_SIGNATURE = "00000000";
const PERSISTED = Object.freeze({ order_id: "79000000-0000-4000-8000-000000000001", order_reference: "NUE-009001", created_at: NOW.toISOString(), payment_status: "unpaid", fulfilment_status: "pending" });

/** Returns a product row as the quote loader reads it. */
function productRow(overrides) {
  return {
    product_type: "standard", status: "available", price_kobo: null, calories: null, sort_order: 0, default_variant_id: null,
    allergens: [], allergens_confirmed: true, meal_slots: [], category: { is_enabled: true }, ...overrides,
  };
}

/** Returns a variant row as the quote loader reads it. */
function variantRow(overrides) {
  return { status: "available", calories: null, sort_order: 0, allergens: [], allergens_confirmed: true, ...overrides };
}

/** Builds the default database rows. Every option can be overridden per test. */
function dbRows({ products = {}, variants = {}, plans = {}, costs = [], settings = {} } = {}) {
  const productRows = [
    productRow({ id: IDs.creamy, name: "Creamy Chicken", price_kobo: 500_000, calories: 600, allergens: ["dairy"], meal_slots: ["lunch"] }),
    productRow({ id: IDs.salad, name: "Chicken Salad Bowl", price_kobo: 450_000, calories: 550, meal_slots: ["lunch"], sort_order: 1 }),
    productRow({ id: IDs.wrap, name: "Fish Wrap", price_kobo: 480_000, calories: null, allergens: ["fish"], meal_slots: ["lunch"], sort_order: 2 }),
    productRow({ id: IDs.stew, name: "Mystery Stew", price_kobo: 400_000, calories: 500, allergens_confirmed: false, meal_slots: ["lunch"], sort_order: 3 }),
    productRow({ id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", meal_slots: ["dinner"], sort_order: 4 }),
    productRow({ id: IDs.platter, name: "Big Platter", price_kobo: 5_000_000, calories: 1200, meal_slots: [], sort_order: 5 }),
  ].map((row) => ({ ...row, ...(products[row.id] || {}) }));
  const variantRows = [
    variantRow({ id: IDs.rice, product_id: IDs.bowl, name: "Rice", price_kobo: 600_000, calories: 650, allergens: ["egg"] }),
    variantRow({ id: IDs.beans, product_id: IDs.bowl, name: "Beans", price_kobo: 550_000, calories: 600, sort_order: 1 }),
  ].map((row) => ({ ...row, ...(variants[row.id] || {}) }));
  const planRows = [
    { id: IDs.plan, name: "Nuede Lean", status: "available", price_kobo: null, duration_days: 2, included_slots: ["lunch", "dinner"] },
    { id: IDs.stewPlan, name: "Stew Day", status: "available", price_kobo: null, duration_days: 1, included_slots: ["lunch"] },
    { id: IDs.platterPlan, name: "Platter Day", status: "available", price_kobo: null, duration_days: 1, included_slots: ["lunch"] },
    { id: IDs.hiddenPlan, name: "Hidden Plan", status: "hidden", price_kobo: 1, duration_days: 1, included_slots: ["lunch"] },
    { id: IDs.soldOutPlan, name: "Sold Out Plan", status: "sold_out", price_kobo: null, duration_days: 1, included_slots: ["lunch"] },
  ].map((row) => ({ ...row, ...(plans[row.id] || {}) }));
  const items = [
    ...[1, 2].flatMap((day) => [
      { meal_plan_id: IDs.plan, day_number: day, meal_slot: "lunch", product_id: IDs.creamy, variant_id: null },
      { meal_plan_id: IDs.plan, day_number: day, meal_slot: "dinner", product_id: IDs.bowl, variant_id: IDs.rice },
    ]),
    { meal_plan_id: IDs.stewPlan, day_number: 1, meal_slot: "lunch", product_id: IDs.stew, variant_id: null },
    { meal_plan_id: IDs.platterPlan, day_number: 1, meal_slot: "lunch", product_id: IDs.platter, variant_id: null },
    { meal_plan_id: IDs.hiddenPlan, day_number: 1, meal_slot: "lunch", product_id: IDs.salad, variant_id: null },
    { meal_plan_id: IDs.soldOutPlan, day_number: 1, meal_slot: "lunch", product_id: IDs.salad, variant_id: null },
  ];
  return {
    plans: planRows,
    items,
    products: productRows,
    variants: variantRows,
    costs,
    settings: { discount_bps: 1000, min_margin_bps: 0, min_price_per_meal_kobo: null, ...settings },
  };
}

/** Builds the quote context from database rows, filtering items to published plans like the loader. */
function contextFrom(rows) {
  return buildMealPlanQuoteContext(rows);
}

/** Converts database rows into the order engine's catalog context (loadOrderContext shape). */
function orderContext(rows, { zoneFee = 200_000 } = {}) {
  return {
    products: rows.products.map((row) => ({
      id: row.id, name: row.name, product_type: row.product_type, price_kobo: row.price_kobo, calories: row.calories,
      protein_g: null, carbohydrates_g: null, fat_g: null, status: row.status,
      requires_variant_selection: row.product_type === "grouped" && !row.default_variant_id, default_variant_id: row.default_variant_id,
    })),
    variants: rows.variants.map((row) => ({
      id: row.id, product_id: row.product_id, name: row.name, price_kobo: row.price_kobo, calories: row.calories,
      protein_g: null, carbohydrates_g: null, fat_g: null, status: row.status,
    })),
    addons: [],
    assignments: [],
    deliveryZone: { id: IDs.zone, name: "Central", fee_kobo: zoneFee, is_active: true },
    checkoutSettings: { paystack_enabled: true, whatsapp_enabled: true },
  };
}

/** Returns a meal-plan checkout candidate. */
function payload({ planId = IDs.plan, allergies = [], otherAllergies = "", allergyAcknowledged = false, quoteSignature = STALE_SIGNATURE, paymentMethod = "whatsapp" } = {}) {
  return {
    orderType: "meal_plan",
    customer: { fullName: "Ada Okafor", phone: "08000000000", email: "ada@example.com", address: "14 Quiet Street, Abuja", landmark: "" },
    deliveryZoneId: IDs.zone,
    paymentMethod,
    mealPlanId: planId,
    startDate: START,
    preferences: { goal: null, allergies, otherAllergies, allergyAcknowledged },
    quoteSignature,
  };
}

/** Returns the signature of the server's current quote for a plan and allergies. */
function signatureFor(rows, planId, allergies) {
  const context = contextFrom(rows);
  return quoteMealPlan(context, context.plans.get(planId), [...allergies].sort()).quoteSignature;
}

/**
 * Runs the full engine on rows. By default the request carries the signature
 * of the quote the customer saw (`shownRows`, default the same rows).
 * Returns the response and every snapshot that reached persistence.
 */
async function runOrder(candidate, { rows = dbRows(), shownRows = rows, sign = true, quote, catalogRows = rows } = {}) {
  const request = sign
    ? { ...candidate, quoteSignature: signatureFor(shownRows, candidate.mealPlanId, candidate.preferences.allergies) }
    : candidate;
  const persisted = [];
  const context = contextFrom(rows);
  const response = await createAuthoritativeOrder(request, null, {
    loadMealPlan: async (_client, parsed) => resolveFixedMealPlan(parsed, context, { now: NOW, ...(quote ? { quote } : {}) }),
    loadContext: async () => orderContext(catalogRows),
    persist: async (_client, snapshot) => {
      persisted.push(snapshot);
      return PERSISTED;
    },
  });
  return { response, snapshot: persisted[0], persisted };
}

/** Runs an order that must fail; returns the error and asserts nothing was persisted. */
async function rejectedOrder(candidate, options = {}) {
  const persisted = [];
  const rows = options.rows ?? dbRows();
  const request = options.sign === false
    ? candidate
    : { ...candidate, quoteSignature: signatureFor(options.shownRows ?? rows, candidate.mealPlanId, candidate.preferences.allergies) };
  const context = contextFrom(rows);
  let caught;
  try {
    await createAuthoritativeOrder(request, null, {
      loadMealPlan: async (_client, parsed) => resolveFixedMealPlan(parsed, context, { now: NOW, ...(options.quote ? { quote: options.quote } : {}) }),
      loadContext: async () => orderContext(options.catalogRows ?? rows),
      persist: async (_client, snapshot) => { persisted.push(snapshot); return PERSISTED; },
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof OrderError, `expected an OrderError, got ${caught}`);
  assert.equal(persisted.length, 0, "nothing is persisted");
  return caught;
}

/** Independently re-derives one line's allergens and confirmation from raw rows. */
function lineFacts(rows, line) {
  const product = rows.products.find((row) => row.id === line.product_id);
  const variant = line.variant_id ? rows.variants.find((row) => row.id === line.variant_id && row.product_id === line.product_id) : null;
  return {
    allergens: [...(product?.allergens || []), ...(variant?.allergens || [])],
    confirmed: product?.allergens_confirmed === true && (line.variant_id ? variant?.allergens_confirmed === true : true),
    exists: Boolean(product) && (!line.variant_id || Boolean(variant)),
  };
}

/** Asserts the safety invariant and swap consistency on a persisted snapshot. */
function assertSafeSnapshot(rows, snapshot, allergies) {
  const selected = new Set(allergies);
  for (const line of snapshot.items) {
    const facts = lineFacts(rows, line);
    assert.ok(facts.exists, "every persisted meal exists");
    assert.deepEqual(facts.allergens.filter((key) => selected.has(key)), [], `no selected allergen on ${line.scheduled_for} ${line.meal_slot}`);
    if (selected.size > 0) assert.equal(facts.confirmed, true, `confirmed allergens on ${line.scheduled_for} ${line.meal_slot}`);
    assert.ok(line.substitution_allergens.every((key) => selected.has(key)), "swap reasons are declared allergens");
    if (line.replaced_product_id === null) assert.deepEqual(line.substitution_allergens, []);
    else assert.ok(line.replaced_product_id !== line.product_id || line.replaced_variant_id !== line.variant_id, "a swap changes the meal");
  }
  const order = snapshot.order;
  assert.equal(order.meal_plan_substitution_count, snapshot.items.filter((line) => line.replaced_product_id !== null).length);
  assert.equal(order.meal_plan_discount_kobo, order.meal_plan_meals_total_kobo - order.subtotal_kobo);
  assert.equal(order.meal_plan_meals_total_kobo, snapshot.items.reduce((sum, line) => sum + line.unit_base_price_kobo, 0));
  assert.equal(order.total_kobo, order.subtotal_kobo + order.delivery_fee_kobo);
}

// ---------------------------------------------------------------------------
// Order engine
// ---------------------------------------------------------------------------

test("a dairy customer's dairy meals are swapped, persisted with swap fields, and priced from the resolved meals", async () => {
  const rows = dbRows();
  const { response, snapshot } = await runOrder(payload({ allergies: ["dairy"] }), { rows });
  assert.deepEqual(snapshot.items.map((line) => [line.scheduled_for, line.meal_slot, line.product_name, line.variant_name, line.replaced_product_name, line.substitution_allergens]), [
    ["2026-12-03", "lunch", "Chicken Salad Bowl", null, "Creamy Chicken", ["dairy"]],
    ["2026-12-03", "dinner", "Build a Bowl", "Rice", null, []],
    // Substitutes are spread across the plan: the wrap has no fish problem here.
    ["2026-12-04", "lunch", "Fish Wrap", null, "Creamy Chicken", ["dairy"]],
    ["2026-12-04", "dinner", "Build a Bowl", "Rice", null, []],
  ]);
  assert.deepEqual(snapshot.items.map((line) => line.replaced_product_id), [IDs.creamy, null, IDs.creamy, null]);
  // Every line keeps its own price (A2): 4,500 + 6,000 + 4,800 + 6,000 = ₦21,300.
  assert.deepEqual(snapshot.items.map((line) => line.unit_base_price_kobo), [450_000, 600_000, 480_000, 600_000]);
  assert.equal(snapshot.order.meal_plan_meals_total_kobo, 2_130_000);
  // 10% off ₦21,300 = ₦19,170 (already a whole naira).
  assert.equal(snapshot.order.subtotal_kobo, 1_917_000);
  assert.equal(snapshot.order.meal_plan_discount_kobo, 213_000);
  assert.equal(snapshot.order.meal_plan_discount_bps_applied, 1000);
  assert.equal(snapshot.order.meal_plan_substitution_count, 2);
  assert.equal(snapshot.order.meal_plan_cost_total_kobo, null);
  assert.deepEqual(snapshot.order.meal_plan_pricing_flags, []);
  assert.equal(snapshot.order.delivery_fee_kobo, 400_000);
  assert.equal(snapshot.order.total_kobo, 2_317_000);
  assertSafeSnapshot(rows, snapshot, ["dairy"]);

  // The RPC payload carries the swap fields for every plan line.
  const sent = persistenceItems(snapshot.items);
  assert.deepEqual(Object.keys(sent[0]).filter((key) => key.startsWith("replaced_") || key === "substitution_allergens").sort(), [
    "replaced_product_id", "replaced_product_name", "replaced_variant_id", "replaced_variant_name", "substitution_allergens",
  ]);
  assert.equal(sent[0].replaced_product_name, "Creamy Chicken");

  // The response: the price breakdown and swaps, never costs or flags.
  assert.equal(response.subtotalKobo, 1_917_000);
  assert.equal(response.mealPlan.mealsTotalKobo, 2_130_000);
  assert.equal(response.mealPlan.discountKobo, 213_000);
  assert.equal(response.mealPlan.subtotalKobo, 1_917_000);
  assert.deepEqual(response.mealPlan.substitutions.map((swap) => [swap.scheduledFor, swap.mealSlot, swap.productName, swap.replaced.productName, swap.allergens]), [
    ["2026-12-03", "lunch", "Chicken Salad Bowl", "Creamy Chicken", ["dairy"]],
    ["2026-12-04", "lunch", "Fish Wrap", "Creamy Chicken", ["dairy"]],
  ]);
  assert.doesNotMatch(JSON.stringify(response), /cost|flags|margin|marginChecked|cost_missing|discount_capped|below_margin|min_price_floor/i);
});

test("same-meal options are preferred: an egg customer keeps the bowl with its Beans option", async () => {
  const { snapshot } = await runOrder(payload({ allergies: ["egg"] }));
  const dinners = snapshot.items.filter((line) => line.meal_slot === "dinner");
  assert.deepEqual(dinners.map((line) => [line.product_id, line.variant_id, line.replaced_product_id, line.replaced_variant_id, line.replaced_variant_name, line.substitution_allergens]), [
    [IDs.bowl, IDs.beans, IDs.bowl, IDs.rice, "Rice", ["egg"]],
    [IDs.bowl, IDs.beans, IDs.bowl, IDs.rice, "Rice", ["egg"]],
  ]);
});

test("no allergies: the same meals, the discounted meals total, and no swap fields", async () => {
  const rows = dbRows();
  const { snapshot, response } = await runOrder(payload(), { rows });
  assert.deepEqual(snapshot.items.map((line) => [line.product_id, line.variant_id]), [
    [IDs.creamy, null], [IDs.bowl, IDs.rice], [IDs.creamy, null], [IDs.bowl, IDs.rice],
  ]);
  assert.ok(snapshot.items.every((line) => line.replaced_product_id === null && line.replaced_product_name === null && line.substitution_allergens.length === 0));
  // (5,000 + 6,000) × 2 = ₦22,000; 10% off = ₦19,800.
  assert.equal(snapshot.order.meal_plan_meals_total_kobo, 2_200_000);
  assert.equal(snapshot.order.subtotal_kobo, 1_980_000);
  assert.equal(snapshot.order.meal_plan_substitution_count, 0);
  assert.deepEqual(response.mealPlan.substitutions, []);
  assertSafeSnapshot(rows, snapshot, []);
});

test("an unresolvable slot is a 422 MEAL_PLAN_NO_SAFE_ALTERNATIVE naming the days, slots and allergens; nothing is persisted", async () => {
  // Dairy and fish rule out the chicken and the wrap; the salad is sold out.
  const rows = dbRows({ products: { [IDs.salad]: { status: "sold_out" } } });
  const error = await rejectedOrder(payload({ allergies: ["dairy", "fish"], allergyAcknowledged: true }), { rows });
  assert.equal(error.code, "MEAL_PLAN_NO_SAFE_ALTERNATIVE");
  assert.equal(error.status, 422);
  assert.equal(error.stage, "meal_plan");
  assert.match(error.message, /Day 1 lunch \(Dairy\) and Day 2 lunch \(Dairy\)/);
  assert.match(error.message, /\+234 907 601 0745/);
  assert.deepEqual(error.details.map(({ dayNumber, mealSlot, reason, allergens }) => ({ dayNumber, mealSlot, reason, allergens })), [
    { dayNumber: 1, mealSlot: "lunch", reason: "allergen", allergens: ["dairy"] },
    { dayNumber: 2, mealSlot: "lunch", reason: "allergen", allergens: ["dairy"] },
  ]);
  // The public envelope carries the details, and nothing internal.
  const body = publicErrorBody(error);
  assert.equal(body.error.details.length, 2);
  assert.doesNotMatch(JSON.stringify(body), /cost|flags|margin/i);

  // An unconfirmed original with no confirmed replacement is unresolved too.
  const noSwaps = dbRows({ products: { [IDs.salad]: { status: "sold_out" }, [IDs.wrap]: { allergens_confirmed: false }, [IDs.creamy]: { status: "hidden" } } });
  const unconfirmed = await rejectedOrder(payload({ planId: IDs.stewPlan, allergies: ["egg"] }), { rows: noSwaps });
  assert.equal(unconfirmed.code, "MEAL_PLAN_NO_SAFE_ALTERNATIVE");
  assert.match(unconfirmed.message, /Day 1 lunch \(allergen information not confirmed\)/);
  assert.equal(unconfirmed.details[0].reason, "unconfirmed");
});

test("an unconfirmed meal is swapped when any allergen is selected, with no reason allergen", async () => {
  const rows = dbRows();
  const { snapshot, response } = await runOrder(payload({ planId: IDs.stewPlan, allergies: ["egg"] }), { rows });
  assert.deepEqual(snapshot.items.map((line) => [line.product_name, line.replaced_product_name, line.substitution_allergens]), [["Chicken Salad Bowl", "Mystery Stew", []]]);
  assertSafeSnapshot(rows, snapshot, ["egg"]);
  // Without allergies the unconfirmed meal is kept: an empty list proves nothing, but nothing was asked.
  const kept = await runOrder(payload({ planId: IDs.stewPlan }), { rows });
  assert.equal(kept.snapshot.items[0].product_name, "Mystery Stew");
  assert.match(buildWhatsappMessage(response), /Day 1 · Lunch: Chicken Salad Bowl \(swapped from Mystery Stew – allergens not confirmed\)/);
});

test("other allergies still need the acknowledgement (422); with it the order succeeds", async () => {
  const error = await rejectedOrder(payload({ otherAllergies: "kiwi" }));
  assert.equal(error.code, "ALLERGY_ACKNOWLEDGEMENT_REQUIRED");
  assert.equal(error.status, 422);
  assert.equal(error.details[0].path, "preferences.allergyAcknowledged");
  const { snapshot, response } = await runOrder(payload({ otherAllergies: "kiwi", allergyAcknowledged: true }));
  assert.equal(snapshot.order.customer_allergies_other, "kiwi");
  assert.equal(snapshot.order.allergy_acknowledged, true);
  assert.equal(response.allergies.guidanceRequired, true);
});

test("selected-allergen conflicts no longer require or accept an acknowledgement", async () => {
  // No acknowledgement needed: the conflicting meals are swapped.
  const { snapshot, response } = await runOrder(payload({ allergies: ["dairy", "egg"], allergyAcknowledged: false }));
  assert.equal(snapshot.order.meal_plan_substitution_count, 4);
  assert.equal(response.allergies.guidanceRequired, false);
  // An acknowledgement cannot keep an unsafe meal.
  const acknowledged = await runOrder(payload({ allergies: ["dairy"], allergyAcknowledged: true }));
  assert.ok(acknowledged.snapshot.items.every((line) => line.product_id !== IDs.creamy));
  // And it cannot override a slot with no safe swap.
  const rows = dbRows({ products: { [IDs.salad]: { status: "sold_out" } } });
  const error = await rejectedOrder(payload({ allergies: ["dairy", "fish"], allergyAcknowledged: true }), { rows });
  assert.equal(error.code, "MEAL_PLAN_NO_SAFE_ALTERNATIVE");
});

test("a stale quote signature is a 409 MEAL_PLAN_QUOTE_CHANGED carrying the fresh public quote", async () => {
  const shown = dbRows();
  // The admin changed a meal's price after the customer saw the quote.
  const repriced = dbRows({ variants: { [IDs.rice]: { price_kobo: 650_000 } } });
  const priceChange = await rejectedOrder(payload(), { rows: repriced, shownRows: shown });
  assert.equal(priceChange.code, "MEAL_PLAN_QUOTE_CHANGED");
  assert.equal(priceChange.status, 409);
  const fresh = priceChange.details[0].quote;
  assert.deepEqual(Object.keys(fresh).sort(), [...PUBLIC_QUOTE_KEYS].sort());
  // (5,000 + 6,500) × 2 = ₦23,000; 10% off = ₦20,700.
  assert.equal(fresh.subtotalKobo, 2_070_000);
  assert.equal(fresh.quoteSignature, signatureFor(repriced, IDs.plan, []));
  assert.doesNotMatch(JSON.stringify(publicErrorBody(priceChange)), /cost|flags|margin/i);

  // A swap candidate sold out, so the dairy customer would get a different meal.
  const soldOut = dbRows({ products: { [IDs.salad]: { status: "sold_out" } } });
  const mealChange = await rejectedOrder(payload({ allergies: ["dairy"] }), { rows: soldOut, shownRows: shown });
  assert.equal(mealChange.code, "MEAL_PLAN_QUOTE_CHANGED");
  assert.deepEqual(mealChange.details[0].quote.schedule.filter((slot) => slot.replaced).map((slot) => slot.productId), [IDs.wrap, IDs.wrap]);

  // The pricing rules changed.
  const ruleChange = await rejectedOrder(payload(), { rows: dbRows({ settings: { discount_bps: 1500 } }), shownRows: shown });
  assert.equal(ruleChange.code, "MEAL_PLAN_QUOTE_CHANGED");

  // An unchanged quote orders normally, and the order charges what the quote showed.
  const context = contextFrom(shown);
  const quote = toPublicQuote(quoteMealPlan(context, context.plans.get(IDs.plan), []));
  const { snapshot } = await runOrder(payload({ quoteSignature: quote.quoteSignature }), { rows: shown, sign: false });
  assert.equal(snapshot.order.subtotal_kobo, quote.subtotalKobo);
  assert.equal(snapshot.order.meal_plan_meals_total_kobo, quote.mealsTotalKobo);
});

test("margin cases 2–4 from Cycle 8 produce the right persisted columns and flags", async () => {
  const settings = { discount_bps: 1000, min_margin_bps: 2000 };
  const cases = [
    { cost: 3_800_000, subtotal: 4_750_000, discount: 250_000, bps: 500, costTotal: 3_800_000, flags: ["discount_capped_by_margin"] },
    { cost: 4_200_000, subtotal: 5_000_000, discount: 0, bps: 0, costTotal: 4_200_000, flags: ["below_margin_at_full_price"] },
    { cost: null, subtotal: 5_000_000, discount: 0, bps: 0, costTotal: null, flags: ["cost_missing"] },
  ];
  for (const expected of cases) {
    const costs = expected.cost === null ? [] : [{ product_id: IDs.platter, variant_id: null, cost_kobo: expected.cost }];
    const rows = dbRows({ settings, costs });
    const { snapshot, response } = await runOrder(payload({ planId: IDs.platterPlan }), { rows });
    assert.deepEqual({
      meals: snapshot.order.meal_plan_meals_total_kobo,
      subtotal: snapshot.order.subtotal_kobo,
      discount: snapshot.order.meal_plan_discount_kobo,
      bps: snapshot.order.meal_plan_discount_bps_applied,
      costTotal: snapshot.order.meal_plan_cost_total_kobo,
      flags: snapshot.order.meal_plan_pricing_flags,
    }, { meals: 5_000_000, subtotal: expected.subtotal, discount: expected.discount, bps: expected.bps, costTotal: expected.costTotal, flags: expected.flags }, JSON.stringify(expected));
    // Admin-only data never reaches the customer.
    const text = JSON.stringify(response);
    assert.doesNotMatch(text, /cost|flags|margin|discount_capped|below_margin|cost_missing/i);
    if (expected.cost !== null) assert.ok(!text.includes(String(expected.cost)), "the cost total is not in the response");
  }
});

test("defensive check: an injected unsafe or unconfirmed substitution result fails with 500 and is never persisted", async () => {
  /** Wraps the real quote but forces the original (unsafe) dairy meals back into the result. */
  const unsafeQuote = (context, plan, allergies) => {
    const real = quoteMealPlan(context, plan, allergies);
    const items = real.substitution.items.map((item) => (item.replaced ? { ...item, productId: item.replaced.productId, variantId: item.replaced.variantId } : item));
    return { ...real, substitution: { ...real.substitution, items, unresolved: [] } };
  };
  const unsafe = await rejectedOrder(payload({ allergies: ["dairy"] }), { quote: unsafeQuote });
  assert.equal(unsafe.code, "ORDER_CREATION_FAILED");
  assert.equal(unsafe.status, 500);
  assert.equal(unsafe.stage, "meal_plan_safety");

  /** Puts an unconfirmed meal into an otherwise safe plan. */
  const unconfirmedQuote = (context, plan, allergies) => {
    const real = quoteMealPlan(context, plan, allergies);
    const items = real.substitution.items.map((item, index) => (index === 0 ? { ...item, productId: IDs.stew, variantId: null, replaced: null } : item));
    return { ...real, substitution: { ...real.substitution, items } };
  };
  const unconfirmed = await rejectedOrder(payload({ allergies: ["egg"] }), { quote: unconfirmedQuote });
  assert.equal(unconfirmed.stage, "meal_plan_safety");

  /** Names a meal the catalog does not have. */
  const missingQuote = (context, plan, allergies) => {
    const real = quoteMealPlan(context, plan, allergies);
    const items = real.substitution.items.map((item, index) => (index === 0 ? { ...item, productId: "29000000-0000-4000-8000-0000000000ff" } : item));
    return { ...real, substitution: { ...real.substitution, items } };
  };
  assert.equal((await rejectedOrder(payload({ allergies: ["egg"] }), { quote: missingQuote })).stage, "meal_plan_safety");
  // The public envelope hides the internal cause.
  assert.deepEqual(publicErrorBody(unsafe), { error: { code: "ORDER_CREATION_FAILED", message: "The meal plan could not be checked. Please try again." } });
});

test("swapped meals pass the same availability checks, and a price change between reads is refused", async () => {
  // The quote picks the salad, but the order-time catalog read finds it sold out.
  const rows = dbRows();
  const error = await rejectedOrder(payload({ allergies: ["dairy"] }), { rows, catalogRows: dbRows({ products: { [IDs.salad]: { status: "sold_out" } } }) });
  assert.equal(error.code, "MEAL_PLAN_MEAL_UNAVAILABLE");
  // The meal price changed between the quote read and the order-time read.
  const raced = await rejectedOrder(payload(), { rows, catalogRows: dbRows({ products: { [IDs.creamy]: { price_kobo: 510_000 } } }) });
  assert.equal(raced.code, "ORDER_CREATION_FAILED");
  assert.equal(raced.stage, "pricing");
  // An unpriced scheduled meal can never be sold.
  const unpriced = await rejectedOrder(payload(), { rows: dbRows({ products: { [IDs.creamy]: { price_kobo: null, status: "price_pending" } } }), sign: false });
  assert.equal(unpriced.code, "MEAL_PLAN_MEAL_UNAVAILABLE");
});

// ---------------------------------------------------------------------------
// Safety property through the real server path
// ---------------------------------------------------------------------------

/** Mulberry32: a small seeded PRNG (test only), so failures reproduce. */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const KEYS = ["dairy", "egg", "fish", "gluten"];

/** Builds random database rows: a menu with mixed statuses, options, tags and confirmations, one plan, and costs. */
function randomRows(random, caseIndex) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const subset = (list, probability) => list.filter(() => random() < probability);
  const id = (prefix, n) => `${prefix}${String(caseIndex).padStart(4, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const products = [];
  const variants = [];
  const productCount = 3 + Math.floor(random() * 6);
  for (let n = 1; n <= productCount; n += 1) {
    const grouped = random() < 0.35;
    const productId = id("2a00", n);
    const status = random() < 0.75 ? "available" : pick(["sold_out", "hidden"]);
    const row = productRow({
      id: productId,
      name: `Meal ${n}`,
      product_type: grouped ? "grouped" : "standard",
      status,
      price_kobo: grouped ? null : (random() < 0.9 ? 100 * (2_000 + Math.floor(random() * 6_000)) : null),
      calories: random() < 0.8 ? 300 + Math.floor(random() * 600) : null,
      sort_order: Math.floor(random() * 5),
      allergens: subset(KEYS, 0.3),
      allergens_confirmed: random() < 0.8,
      meal_slots: subset(["breakfast", "lunch"], 0.6),
      category: { is_enabled: random() < 0.9 },
    });
    if (!grouped && row.price_kobo === null) row.status = "price_pending";
    if (grouped) {
      const optionCount = 1 + Math.floor(random() * 3);
      for (let m = 1; m <= optionCount; m += 1) {
        const optionStatus = random() < 0.75 ? "available" : pick(["sold_out", "hidden"]);
        variants.push(variantRow({
          id: id("3a00", n * 10 + m),
          product_id: productId,
          name: `Option ${n}.${m}`,
          status: optionStatus,
          price_kobo: optionStatus === "hidden" && random() < 0.5 ? null : 100 * (2_000 + Math.floor(random() * 6_000)),
          calories: random() < 0.8 ? 300 + Math.floor(random() * 600) : null,
          sort_order: Math.floor(random() * 3),
          allergens: subset(KEYS, 0.3),
          allergens_confirmed: random() < 0.8,
        }));
      }
      const own = variants.filter((variant) => variant.product_id === productId);
      if (random() < 0.4) row.default_variant_id = pick(own).id;
    }
    products.push(row);
  }

  // Schedule only priced originals, as the publish guard requires.
  const choices = products.flatMap((product) => (product.product_type === "standard"
    ? (product.price_kobo === null ? [] : [{ product_id: product.id, variant_id: null }])
    : variants.filter((variant) => variant.product_id === product.id && variant.price_kobo !== null).map((variant) => ({ product_id: product.id, variant_id: variant.id }))));
  const planId = id("6a00", 1);
  const slots = subset(["breakfast", "lunch"], 0.7);
  const includedSlots = slots.length ? slots : ["lunch"];
  const durationDays = 1 + Math.floor(random() * 3);
  const items = choices.length
    ? Array.from({ length: durationDays }, (_, index) => includedSlots.map((slot) => ({ meal_plan_id: planId, day_number: index + 1, meal_slot: slot, ...pick(choices) }))).flat()
    : [];

  const costs = [
    ...products.filter((product) => product.product_type === "standard" && random() < 0.7).map((product) => ({ product_id: product.id, variant_id: null, cost_kobo: 100 * Math.floor(random() * 4_000) })),
    ...variants.filter(() => random() < 0.7).map((variant) => ({ product_id: null, variant_id: variant.id, cost_kobo: 100 * Math.floor(random() * 4_000) })),
  ];
  return {
    planId,
    allergies: random() < 0.15 ? [] : subset(KEYS, 0.4),
    rows: {
      plans: [{ id: planId, name: "Random Plan", status: "available", price_kobo: null, duration_days: durationDays, included_slots: includedSlots }],
      items,
      products,
      variants,
      costs,
      settings: { discount_bps: pick([0, 750, 1000, 5000]), min_margin_bps: pick([0, 2000]), min_price_per_meal_kobo: pick([null, 300_000]) },
    },
  };
}

// Cycle 12: NUEDE_SAFETY_CASES raises the case count for a one-off long run.
const SAFETY_CASES = Number.parseInt(process.env.NUEDE_SAFETY_CASES ?? "", 10) || 600;

test(`safety property: ${SAFETY_CASES} random menus through resolveFixedMealPlan never persist an unsafe or unconfirmed meal`, () => {
  const random = prng(0x9c_2026);
  const outcomes = { persisted: 0, swapped: 0, noSafe: 0, unavailable: 0 };
  const allowedRejections = new Set(["MEAL_PLAN_NO_SAFE_ALTERNATIVE", "MEAL_PLAN_MEAL_UNAVAILABLE", "MEAL_PLAN_NOT_AVAILABLE"]);
  for (let caseIndex = 0; caseIndex < SAFETY_CASES; caseIndex += 1) {
    const { planId, allergies, rows } = randomRows(random, caseIndex);
    const context = contextFrom(rows);
    let signature = STALE_SIGNATURE;
    try {
      signature = quoteMealPlan(context, context.plans.get(planId), [...allergies].sort()).quoteSignature;
    } catch {
      // The resolver reports why the plan can't be quoted.
    }
    const request = checkoutSubmissionSchema.parse(payload({ planId, allergies, quoteSignature: signature }));
    let snapshot;
    try {
      const mealPlan = resolveFixedMealPlan(request, context, { now: NOW });
      const validated = validateMealPlanContext(request, mealPlan.items, orderContext(rows));
      snapshot = buildOrderSnapshot(request, validated, mealPlan);
    } catch (error) {
      assert.ok(error instanceof OrderError && allowedRejections.has(error.code), `case ${caseIndex}: unexpected ${error?.code || error}`);
      if (error.code === "MEAL_PLAN_NO_SAFE_ALTERNATIVE") {
        outcomes.noSafe += 1;
        assert.ok(allergies.length > 0, "only selected allergens can block a plan");
      } else {
        outcomes.unavailable += 1;
      }
      continue;
    }
    outcomes.persisted += 1;
    if (snapshot.order.meal_plan_substitution_count > 0) outcomes.swapped += 1;
    assertSafeSnapshot(rows, snapshot, allergies);
    // Every persisted meal passed the order-time catalog checks.
    for (const line of snapshot.items) {
      const product = rows.products.find((row) => row.id === line.product_id);
      assert.equal(product.status, "available", `case ${caseIndex}: persisted meals are available`);
    }
  }
  // Each path is exercised often enough to mean something.
  assert.ok(outcomes.persisted >= 100, JSON.stringify(outcomes));
  assert.ok(outcomes.swapped >= 50, JSON.stringify(outcomes));
  assert.ok(outcomes.noSafe >= 50, JSON.stringify(outcomes));
  if (process.env.NUEDE_SAFETY_CASES) console.log(`Cycle 9 safety property: ${SAFETY_CASES} cases, outcomes ${JSON.stringify(outcomes)}`);
});

// ---------------------------------------------------------------------------
// Quote loader and public shape
// ---------------------------------------------------------------------------

/** Returns a fake service-role client that answers by table and records calls. */
function fakeClient(responses, calls = []) {
  return {
    from(table) {
      const builder = {
        select(columns) { calls.push({ table, op: "select", columns }); return builder; },
        eq(column, value) { calls.push({ table, op: "eq", column, value }); return builder; },
        in(column, values) { calls.push({ table, op: "in", column, values }); return builder; },
        maybeSingle() { return Promise.resolve(responses[table]); },
        then(resolveResult, reject) { return Promise.resolve(responses[table]).then(resolveResult, reject); },
      };
      return builder;
    },
    rpc() {
      return Promise.resolve({ data: true, error: null });
    },
  };
}

/** Returns fake table responses from database rows. */
function tableResponses(rows) {
  return {
    meal_plans: { data: rows.plans, error: null },
    meal_plan_items: { data: rows.items, error: null },
    products: { data: rows.products, error: null },
    product_variants: { data: rows.variants, error: null },
    meal_costs: { data: rows.costs, error: null },
    meal_plan_pricing_settings: { data: rows.settings, error: null },
  };
}

test("the quote loader uses a fixed number of queries, whatever the plan and menu size", async () => {
  for (const extraMeals of [0, 40]) {
    const rows = dbRows();
    for (let n = 0; n < extraMeals; n += 1) rows.products.push(productRow({ id: `2b000000-0000-4000-8000-${String(n).padStart(12, "0")}`, name: `Extra ${n}`, price_kobo: 100_000, meal_slots: ["lunch"] }));
    const calls = [];
    const context = await loadMealPlanQuoteContext(fakeClient(tableResponses(rows), calls), [IDs.plan, IDs.stewPlan, IDs.plan]);
    assert.equal(calls.filter(({ op }) => op === "select").length, 7, `${extraMeals} extra meals`);
    assert.equal(context.catalog.size, 6 + extraMeals);
    assert.deepEqual(calls.find(({ table, op }) => table === "meal_plans" && op === "in").values, [IDs.plan, IDs.stewPlan]);
  }
  // Only published plans' schedules are used; a hidden-only request reads no catalog, cost or pricing data.
  const calls = [];
  const context = await loadMealPlanQuoteContext(fakeClient(tableResponses({ ...dbRows(), plans: dbRows().plans.filter((plan) => plan.id === IDs.hiddenPlan) }), calls), [IDs.hiddenPlan]);
  assert.equal(context.catalog.size, 0);
  assert.equal(context.settings, null);
  assert.deepEqual(calls.filter(({ op }) => op === "select").map(({ table }) => table).sort(), ["meal_plan_items", "meal_plans"]);
  // A disabled category keeps a scheduled meal but never offers it as a swap.
  const disabled = contextFrom(dbRows({ products: { [IDs.salad]: { category: { is_enabled: false } } } }));
  assert.deepEqual(disabled.catalog.get(IDs.salad).mealSlots, []);
  // Missing pricing settings are a server fault, not "no rules".
  assert.throws(() => contextFrom({ ...dbRows(), settings: null }), (error) => error.code === "ORDER_CREATION_FAILED" && error.status === 500);
});

test("toPublicQuote returns only the allowlisted keys: no cost totals, flags, margin settings or marginChecked", () => {
  const rows = dbRows({ settings: { min_margin_bps: 2000 }, costs: [{ product_id: IDs.salad, variant_id: null, cost_kobo: 123_456 }] });
  const context = contextFrom(rows);
  const internal = quoteMealPlan(context, context.plans.get(IDs.plan), ["dairy"]);
  // The internal result does carry admin-only data...
  assert.ok("costTotalKobo" in internal.pricing && "flags" in internal.pricing && "marginChecked" in internal.pricing);
  assert.deepEqual([...internal.pricing.flags], ["cost_missing"]);
  // ...and the public quote has exactly the allowed keys, at every level.
  const quote = toPublicQuote(internal);
  assert.deepEqual(Object.keys(quote).sort(), [...PUBLIC_QUOTE_KEYS].sort());
  assert.deepEqual([...PUBLIC_QUOTE_KEYS].sort(), [
    "appliedDiscountBps", "discountKobo", "id", "mealsTotalKobo", "planAllergens", "quoteSignature", "schedule", "subtotalKobo", "unresolved",
  ]);
  for (const slot of quote.schedule) assert.deepEqual(Object.keys(slot).sort(), ["dayNumber", "mealSlot", "productId", "reasonAllergens", "replaced", "variantId"]);
  for (const slot of quote.schedule.filter((entry) => entry.replaced)) assert.deepEqual(Object.keys(slot.replaced).sort(), ["productId", "variantId"]);
  const text = JSON.stringify(quote);
  assert.doesNotMatch(text, /cost|flags|margin|marginChecked|minPrice|"discountBps"|\b123456\b/i);

  const unresolvedRows = dbRows({ products: { [IDs.salad]: { status: "sold_out" } } });
  const unresolvedContext = contextFrom(unresolvedRows);
  const unresolved = toPublicQuote(quoteMealPlan(unresolvedContext, unresolvedContext.plans.get(IDs.plan), ["dairy", "fish"]));
  assert.equal(unresolved.unresolved.length, 2);
  for (const slot of unresolved.unresolved) assert.deepEqual(Object.keys(slot).sort(), ["allergens", "dayNumber", "mealSlot", "productId", "reason", "variantId"]);
});

// ---------------------------------------------------------------------------
// quote-meal-plan Edge Function
// ---------------------------------------------------------------------------

/** Builds a quote request. */
function quoteRequest(body, { method = "POST", headers = {} } = {}) {
  return new Request("http://local/quote-meal-plan", {
    method,
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9", ...headers },
    ...(method === "POST" || method === "PUT" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

/** Runs the handler against database rows with a recording logger. */
async function callQuote(body, { rows = dbRows(), rateLimit = async () => true, requestOptions, loadContext } = {}) {
  const logs = [];
  const logger = { error: (...args) => logs.push(args) };
  const response = await handleQuoteMealPlanRequest(quoteRequest(body, requestOptions), {
    client: fakeClient(tableResponses(rows)),
    logger,
    rateLimit,
    ...(loadContext ? { createQuotes: (candidate, client) => quoteMealPlans(candidate, client, { loadContext }) } : {}),
  });
  return { response, logs, json: response.status === 204 ? null : await response.json() };
}

test("quote-meal-plan quotes a batch, returning per-plan errors for hidden or unknown plans", async () => {
  const { response, json } = await callQuote({ mealPlanIds: [IDs.plan, IDs.hiddenPlan, IDs.unknownPlan, IDs.soldOutPlan], allergies: ["dairy"] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(Object.keys(json), ["quotes"]);
  assert.equal(json.quotes.length, 4);
  assert.deepEqual(json.quotes[1], { id: IDs.hiddenPlan, error: "MEAL_PLAN_NOT_AVAILABLE" });
  assert.deepEqual(json.quotes[2], { id: IDs.unknownPlan, error: "MEAL_PLAN_NOT_AVAILABLE" });
  // Published plans are quoted, sold-out ones included.
  assert.equal(json.quotes[3].id, IDs.soldOutPlan);
  const quote = json.quotes[0];
  assert.deepEqual(Object.keys(quote).sort(), [...PUBLIC_QUOTE_KEYS].sort());
  assert.equal(quote.subtotalKobo, 1_917_000);
  assert.equal(quote.substitutionCount, undefined);
  assert.deepEqual(quote.schedule.filter((slot) => slot.replaced).map((slot) => slot.reasonAllergens), [["dairy"], ["dairy"]]);
  // The quote the browser sees is the one checkout accepts.
  const { snapshot } = await runOrder(payload({ allergies: ["dairy"], quoteSignature: quote.quoteSignature }), { sign: false });
  assert.equal(snapshot.order.subtotal_kobo, quote.subtotalKobo);
  // A plan with an unpriced meal fails alone.
  const unpriced = await callQuote({ mealPlanIds: [IDs.platterPlan, IDs.plan], allergies: [] }, { rows: dbRows({ products: { [IDs.platter]: { price_kobo: null, status: "price_pending" } } }) });
  assert.deepEqual(unpriced.json.quotes[0], { id: IDs.platterPlan, error: "MEAL_PLAN_MEAL_UNAVAILABLE" });
  assert.equal(unpriced.json.quotes[1].id, IDs.plan);
});

test("quote-meal-plan never returns cost, margin or flag data", async () => {
  const rows = dbRows({
    settings: { min_margin_bps: 2000, min_price_per_meal_kobo: 777_700 },
    costs: [{ product_id: IDs.platter, variant_id: null, cost_kobo: 3_812_345 }, { product_id: null, variant_id: IDs.rice, cost_kobo: 222_333 }],
  });
  const { json } = await callQuote({ mealPlanIds: [IDs.plan, IDs.platterPlan, IDs.stewPlan], allergies: [] }, { rows });
  const text = JSON.stringify(json);
  assert.doesNotMatch(text, /cost|flag|margin|marginChecked|discount_capped|below_margin|min_price|cost_missing|\b3812345\b|\b222333\b|\b777700\b|\b2000\b/i);
  for (const quote of json.quotes) assert.deepEqual(Object.keys(quote).sort(), [...PUBLIC_QUOTE_KEYS].sort());
});

test("quote-meal-plan validates input strictly", async () => {
  for (const body of [
    {},
    { mealPlanIds: [], allergies: [] },
    { mealPlanIds: ["nope"], allergies: [] },
    { mealPlanIds: [IDs.plan], allergies: ["milk"] },
    { mealPlanIds: [IDs.plan], allergies: ["dairy", "dairy"] },
    { mealPlanIds: Array.from({ length: 11 }, () => IDs.plan), allergies: [] },
    { mealPlanIds: [IDs.plan], allergies: [], priceKobo: 1 },
    { mealPlanIds: [IDs.plan] },
  ]) {
    const { response, json } = await callQuote(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(json.error.code, "INVALID_REQUEST");
  }
  assert.equal(mealPlanQuoteRequestSchema.safeParse({ mealPlanIds: Array.from({ length: 10 }, () => IDs.plan), allergies: ["dairy", "egg"] }).success, true);
  const invalidJson = await callQuote("{not json");
  assert.equal(invalidJson.response.status, 400);
  assert.equal(invalidJson.json.error.code, "INVALID_JSON");
  const tooLarge = await callQuote({ mealPlanIds: [IDs.plan], allergies: [], padding: "x".repeat(9_000) });
  assert.equal(tooLarge.response.status, 413);
  assert.equal(tooLarge.json.error.code, "PAYLOAD_TOO_LARGE");
});

test("quote-meal-plan handles methods, CORS, rate limiting and failures without logging customer data", async () => {
  const options = await callQuote(null, { requestOptions: { method: "OPTIONS" } });
  assert.equal(options.response.status, 204);
  assert.equal(options.response.headers.get("access-control-allow-methods"), "POST, OPTIONS");
  for (const method of ["GET", "PUT", "DELETE"]) {
    const { response, json } = await callQuote({}, { requestOptions: { method } });
    assert.equal(response.status, 405, method);
    assert.equal(json.error.code, "METHOD_NOT_ALLOWED");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
  }
  let bucket;
  const limited = await callQuote({ mealPlanIds: [IDs.plan], allergies: ["dairy"] }, { rateLimit: async (_client, _request, limit) => { bucket = limit; return false; } });
  assert.equal(limited.response.status, 429);
  assert.equal(limited.json.error.code, "RATE_LIMITED");
  assert.equal(bucket, RATE_LIMITS.mealPlanQuote);
  assert.match(RATE_LIMITS.mealPlanQuote.bucket, /^[a-z_]{1,40}$/, "the bucket name passes consume_rate_limit's check");

  const failed = await callQuote({ mealPlanIds: [IDs.plan], allergies: ["dairy", "sesame"] }, {
    loadContext: async () => { throw new OrderError("ORDER_CREATION_FAILED", "The meal plan could not be checked. Please try again.", { status: 500, stage: "meal_plan_quote", cause: new Error("db password=hunter2") }); },
  });
  assert.equal(failed.response.status, 500);
  assert.equal(failed.json.error.code, "ORDER_CREATION_FAILED");
  assert.doesNotMatch(JSON.stringify(failed.json), /hunter2/);
  assert.deepEqual(failed.logs, [["Meal plan quote failed", { code: "ORDER_CREATION_FAILED", stage: "meal_plan_quote" }]]);
  assert.doesNotMatch(JSON.stringify(failed.logs), /dairy|sesame/);

  const unexpected = await callQuote({ mealPlanIds: [IDs.plan], allergies: [] }, { loadContext: async () => { throw new Error("boom"); } });
  assert.equal(unexpected.response.status, 500);
  assert.doesNotMatch(JSON.stringify(unexpected.json), /boom/);
});

test("quote-meal-plan is read-only and wired like the other public functions", async () => {
  const handler = await read("supabase/functions/quote-meal-plan/handler.js");
  const index = await read("supabase/functions/quote-meal-plan/index.js");
  const config = await read("supabase/config.toml");
  const readme = await read("supabase/functions/README.md");
  assert.doesNotMatch(handler, /\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.rpc\(|create_order_atomic|persistOrder|persistence/);
  assert.match(index, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(config, /\[functions\.quote-meal-plan\]\nverify_jwt = false\nentrypoint = "\.\/functions\/quote-meal-plan\/index\.js"/);
  assert.match(readme, /quote-meal-plan/);
  assert.match(readme, /MEAL_PLAN_QUOTE_CHANGED/);
  // The quote module is the only Edge Function code that reads costs or margin settings.
  const offenders = [];
  /** Collects Edge Function files mentioning admin-only pricing data. */
  async function scan(directory) {
    for (const entry of await readdir(path.join(repositoryRoot, directory), { withFileTypes: true })) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory()) await scan(relative);
      else if (/\.js$/.test(entry.name) && /meal_costs|meal_plan_pricing_settings|min_margin_bps|cost_kobo/.test(await read(relative))) offenders.push(relative.split(path.sep).join("/"));
    }
  }
  await scan("supabase/functions");
  assert.deepEqual(offenders, ["supabase/functions/_shared/order/mealPlanQuote.js"]);
});

// ---------------------------------------------------------------------------
// WhatsApp, migration and contract
// ---------------------------------------------------------------------------

test("WhatsApp lists swaps and the itemised plan price within the existing message", async () => {
  const rows = dbRows({ settings: { discount_bps: 749 } });
  const { response } = await runOrder(payload({ allergies: ["dairy", "egg"] }), { rows });
  const message = buildWhatsappMessage(response);
  assert.match(message, /Meal swaps for your allergies\nDay 1 · Lunch: Chicken Salad Bowl \(swapped from Creamy Chicken – dairy\)\nDay 1 · Dinner: Build a Bowl — Beans \(swapped from Build a Bowl — Rice – eggs\)\nDay 2 · Lunch: Fish Wrap \(swapped from Creamy Chicken – dairy\)\nDay 2 · Dinner: Build a Bowl — Beans \(swapped from Build a Bowl — Rice – eggs\)\n\nSchedule/);
  // Meals: 4,500 + 5,500 + 4,800 + 5,500 = ₦20,300; 7.49% off rounded up to the naira.
  assert.equal(response.mealPlan.mealsTotalKobo, 2_030_000);
  assert.equal(response.subtotalKobo, 1_878_000);
  assert.equal(response.mealPlan.appliedDiscountBps, 748);
  assert.match(message, /Meals total: ₦20,300\nMeal plan discount \(7\.48%\): −₦1,520\nPlan price: ₦18,780\nDelivery fee: ₦4,000 \(₦2,000 × 2 days\)\nTotal: ₦22,780\nPayment status: Unpaid/);
  assert.doesNotMatch(message, /cost|margin|flag/i);
  assert.ok(message.length < 4_000, "the message stays short");
});

test("the Cycle 9 migration is new, still the newest order and publish-guard definition, and redefines both", async () => {
  const files = (await readdir(path.join(repositoryRoot, "supabase/migrations"))).filter((file) => file.endsWith(".sql")).sort();
  const index = files.indexOf("20261130000200_meal_plan_v2_orders.sql");
  assert.ok(index > 0, "the Cycle 9 migration exists");
  // Later cycles (Cycle 11: admin analytics) may add migrations, but none may
  // redefine order persistence or the publish guard after this one.
  for (const later of files.slice(index + 1)) {
    const text = await read(`supabase/migrations/${later}`);
    assert.doesNotMatch(text, /function public\.create_order_atomic|function private\.meal_plan_publish_problem/, later);
  }
  const sql = await read("supabase/migrations/20261130000200_meal_plan_v2_orders.sql");
  for (const column of ["meal_plan_meals_total_kobo", "meal_plan_discount_kobo", "meal_plan_discount_bps_applied", "meal_plan_cost_total_kobo", "meal_plan_pricing_flags", "meal_plan_substitution_count", "replaced_product_id", "replaced_variant_id", "replaced_product_name", "replaced_variant_name", "substitution_allergens"]) {
    assert.match(sql, new RegExp(column), column);
  }
  assert.match(sql, /create or replace function public\.create_order_atomic\(p_order jsonb, p_items jsonb\)/);
  assert.match(sql, /grant execute on function public\.create_order_atomic\(jsonb, jsonb\) to service_role/);
  assert.match(sql, /revoke all on function public\.create_order_atomic\(jsonb, jsonb\) from public, anon, authenticated/);
  assert.match(sql, /drop constraint meal_plans_visible_price_required/);
  assert.match(sql, /comment on column public\.meal_plans\.price_kobo is\s+'DEPRECATED/);
  assert.match(sql, /Set a price for every meal in this plan before publishing\./);
  assert.doesNotMatch(sql, /Set a price before publishing this plan/);
  const pgtap = await read("supabase/tests/database/017_meal_plan_v2_orders.test.sql");
  assert.match(pgtap, /a plan with an unpriced standard meal cannot publish/);
  assert.match(pgtap, /an inconsistent discount is rejected/);
});

test("the meal-plan checkout contract requires the quote signature and keeps cart orders unchanged", () => {
  assert.equal(checkoutSubmissionSchema.safeParse(payload()).success, true);
  const missing = payload();
  delete missing.quoteSignature;
  assert.equal(checkoutSubmissionSchema.safeParse(missing).success, false);
  const cart = {
    orderType: "cart",
    customer: payload().customer,
    deliveryZoneId: IDs.zone,
    paymentMethod: "whatsapp",
    items: [{ productId: IDs.salad, variantId: null, addonIds: [], quantity: 1 }],
  };
  assert.equal(checkoutSubmissionSchema.safeParse(cart).success, true);
  assert.equal(checkoutSubmissionSchema.safeParse({ ...cart, quoteSignature: "0a1b2c3d" }).success, false, "carts carry no quote");
});
