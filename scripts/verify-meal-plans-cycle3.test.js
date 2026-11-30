import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

import { isMealPlanStartDateAllowed, lagosCalendarDate, mealPlanStartDateRange } from "@nuede/domain/meal-plans";
import { checkoutSubmissionSchema } from "@nuede/validation/checkout";
import { createAuthoritativeOrder } from "../supabase/functions/_shared/order/engine.js";
import { OrderError } from "../supabase/functions/_shared/order/errors.js";
import { loadFixedMealPlan, resolveFixedMealPlan } from "../supabase/functions/_shared/order/mealPlan.js";
import { buildMealPlanQuoteContext, quoteMealPlan } from "../supabase/functions/_shared/order/mealPlanQuote.js";
import { flattenOrderItems } from "../supabase/functions/_shared/order/request.js";
import { buildWhatsappMessage } from "../supabase/functions/_shared/whatsapp.js";
import { createWhatsappOrder } from "../supabase/functions/create-whatsapp-order/handler.js";

// Fixed meal plans, Cycle 3: server order engine, WhatsApp message and analytics.
// Updated for Meal Plan v2 (Cycle 9): plans are priced from their meals with
// the meal-plan discount, selected allergens are swapped out (never
// acknowledged away), and checkout carries the quote signature.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

const IDs = Object.freeze({
  plan: "60000000-0000-4000-8000-000000000001",
  oats: "20000000-0000-4000-8000-000000000011",
  bowl: "20000000-0000-4000-8000-000000000012",
  yam: "20000000-0000-4000-8000-000000000013",
  rice: "30000000-0000-4000-8000-000000000011",
  beans: "30000000-0000-4000-8000-000000000012",
  zone: "50000000-0000-4000-8000-000000000001",
});

// 2 December 2026, 09:00 in Africa/Lagos: tomorrow is 3 Dec, the window ends 1 Jan.
const NOW = new Date("2026-12-02T08:00:00Z");
const START = "2026-12-03";
// A well-formed signature that matches no real quote.
const STALE_SIGNATURE = "00000000";

/** Returns a strict meal-plan checkout request with optional overrides. */
function payload({ preferences = {}, ...overrides } = {}) {
  return {
    orderType: "meal_plan",
    customer: { fullName: "Ada Okafor", phone: "08000000000", email: "", address: "14 Quiet Street, Abuja", landmark: "" },
    deliveryZoneId: IDs.zone,
    paymentMethod: "whatsapp",
    mealPlanId: IDs.plan,
    startDate: START,
    preferences: { goal: "lose_weight", allergies: [], otherAllergies: "", allergyAcknowledged: false, ...preferences },
    quoteSignature: STALE_SIGNATURE,
    ...overrides,
  };
}

/** Returns a product row as the quote loader reads it. */
function productRow(overrides) {
  return { product_type: "standard", status: "available", calories: null, sort_order: 0, default_variant_id: null, allergens: [], allergens_confirmed: true, meal_slots: [], category: { is_enabled: true }, ...overrides };
}

/**
 * Returns the quote context for a 2-day breakfast + dinner plan. Oat Bowl has
 * dairy (Yam Porridge is its safe breakfast swap); the bowl's Rice option has
 * egg (its Beans option is the same-meal swap). 10% meal-plan discount.
 */
function rows({ plan = {}, items, products, variants, settings } = {}) {
  return buildMealPlanQuoteContext({
    plans: [{ id: IDs.plan, name: "Nuede Lean", status: "available", price_kobo: 2_500_000, duration_days: 2, included_slots: ["dinner", "breakfast"], ...plan }],
    items: items ?? [1, 2].flatMap((day) => [
      { meal_plan_id: IDs.plan, day_number: day, meal_slot: "breakfast", product_id: IDs.oats, variant_id: null },
      { meal_plan_id: IDs.plan, day_number: day, meal_slot: "dinner", product_id: IDs.bowl, variant_id: IDs.rice },
    ]),
    products: products ?? [
      productRow({ id: IDs.oats, name: "Oat Bowl", price_kobo: 600_000, calories: 400, allergens: ["dairy"], meal_slots: ["breakfast"] }),
      productRow({ id: IDs.yam, name: "Yam Porridge", price_kobo: 550_000, calories: 420, meal_slots: ["breakfast"], sort_order: 1 }),
      productRow({ id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", price_kobo: null, meal_slots: ["dinner"], sort_order: 2 }),
    ],
    variants: variants ?? [
      { id: IDs.rice, product_id: IDs.bowl, name: "Rice", status: "available", price_kobo: 900_000, calories: 650, sort_order: 0, allergens: ["egg"], allergens_confirmed: true },
      { id: IDs.beans, product_id: IDs.bowl, name: "Beans", status: "available", price_kobo: 850_000, calories: 600, sort_order: 1, allergens: [], allergens_confirmed: true },
    ],
    costs: [],
    settings: settings ?? { discount_bps: 1000, min_margin_bps: 0, min_price_per_meal_kobo: null },
  });
}

/** Returns the signature of the current server quote for the candidate's allergies. */
function currentSignature(candidate, loaded) {
  const plan = loaded.plans.get(candidate.mealPlanId);
  return quoteMealPlan(loaded, plan, [...candidate.preferences.allergies].sort()).quoteSignature;
}

/** Copies a candidate with the signature the customer would have been shown. */
function signed(candidate, loaded = rows()) {
  return { ...candidate, quoteSignature: currentSignature(candidate, loaded) };
}

/** Parses a candidate (signed with the current quote unless told not to) and resolves it at the fixed test time. */
function resolve(candidate, loaded = rows(), { sign = true } = {}) {
  let request = candidate;
  if (sign) {
    try {
      request = signed(candidate, loaded);
    } catch {
      // An unquotable plan keeps the placeholder; the resolver reports why.
    }
  }
  return resolveFixedMealPlan(checkoutSubmissionSchema.parse(request), loaded, { now: NOW });
}

/** Returns the current catalog rows the shared per-meal checks read. */
function catalog({ oatsStatus = "available", yamStatus = "available", riceStatus = "available", beansStatus = "available", whatsappEnabled = true } = {}) {
  return {
    products: [
      { id: IDs.oats, name: "Oat Bowl", product_type: "standard", price_kobo: 600_000, calories: 400, protein_g: "15.00", carbohydrates_g: "60.00", fat_g: "10.00", status: oatsStatus, requires_variant_selection: false, default_variant_id: null },
      { id: IDs.yam, name: "Yam Porridge", product_type: "standard", price_kobo: 550_000, calories: 420, protein_g: "9.00", carbohydrates_g: "70.00", fat_g: "8.00", status: yamStatus, requires_variant_selection: false, default_variant_id: null },
      { id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", price_kobo: null, calories: null, protein_g: null, carbohydrates_g: null, fat_g: null, status: "available", requires_variant_selection: true, default_variant_id: null },
    ],
    variants: [
      { id: IDs.rice, product_id: IDs.bowl, name: "Rice", price_kobo: 900_000, calories: 650, protein_g: "35.00", carbohydrates_g: "80.00", fat_g: "14.00", status: riceStatus },
      { id: IDs.beans, product_id: IDs.bowl, name: "Beans", price_kobo: 850_000, calories: 600, protein_g: "30.00", carbohydrates_g: "70.00", fat_g: "12.00", status: beansStatus },
    ],
    addons: [],
    assignments: [],
    deliveryZone: { id: IDs.zone, name: "Central", fee_kobo: 200_000, is_active: true },
    checkoutSettings: { paystack_enabled: true, whatsapp_enabled: whatsappEnabled },
  };
}

/** Runs the full engine with injected loaders (signing the request) and captures the persisted snapshot. */
async function runEngine(candidate, { loaded = rows(), context = catalog(), sign = true } = {}) {
  const captured = {};
  const request = sign ? signed(candidate, loaded) : candidate;
  const response = await createAuthoritativeOrder(request, null, {
    loadMealPlan: async (_client, parsed) => resolveFixedMealPlan(parsed, loaded, { now: NOW }),
    loadContext: async (_client, _request, items) => {
      captured.items = items;
      return context;
    },
    persist: async (_client, snapshot) => {
      captured.snapshot = snapshot;
      return { order_id: "70000000-0000-4000-8000-000000000031", order_reference: "NUE-003001", created_at: NOW.toISOString(), payment_status: "unpaid", fulfilment_status: "pending" };
    },
  });
  return { response, ...captured };
}

/** Asserts that a callback throws an OrderError with the given code and HTTP status. */
function assertRejects(callback, code, status) {
  assert.throws(callback, (error) => {
    assert.ok(error instanceof OrderError, `expected OrderError, got ${error}`);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

/** Returns a fake service-role client that answers by table and records each call. */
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
  };
}

test("start-date window is tomorrow to 30 days ahead in Africa/Lagos", () => {
  // 23:30 UTC on 30 Nov is already 1 Dec in Lagos (UTC+1).
  const lateNight = new Date("2026-11-30T23:30:00Z");
  assert.equal(lagosCalendarDate(lateNight), "2026-12-01");
  assert.deepEqual({ ...mealPlanStartDateRange(lateNight) }, { today: "2026-12-01", min: "2026-12-02", max: "2026-12-31" });
  assert.equal(isMealPlanStartDateAllowed("2026-12-01", lateNight), false);
  assert.equal(isMealPlanStartDateAllowed("2026-12-02", lateNight), true);
  assert.equal(isMealPlanStartDateAllowed("2026-12-31", lateNight), true);
  assert.equal(isMealPlanStartDateAllowed("2027-01-01", lateNight), false);
  assert.equal(isMealPlanStartDateAllowed("2026-02-30", lateNight), false);
});

test("strict contract rejects prices, meal lists and other extra fields", () => {
  assert.equal(checkoutSubmissionSchema.safeParse(payload()).success, true);
  for (const extra of [
    { priceKobo: 1 }, { subtotalKobo: 1 }, { totalKobo: 1 }, { deliveryFeeKobo: 0 },
    { days: [] }, { durationDays: 5 }, { items: [] }, { mealPlanName: "Nuede Lean" },
    { mealsTotalKobo: 1 }, { discountKobo: 0 }, { schedule: [] },
  ]) {
    assert.equal(checkoutSubmissionSchema.safeParse({ ...payload(), ...extra }).success, false, JSON.stringify(extra));
  }
  const withConflicts = payload();
  withConflicts.preferences.conflicts = [];
  assert.equal(checkoutSubmissionSchema.safeParse(withConflicts).success, false, "preferences are strict");
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ preferences: { allergies: ["dairy", "dairy"] } })).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ preferences: { allergies: ["nuts"] } })).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ preferences: { goal: "bulk" } })).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ preferences: { otherAllergies: "x".repeat(301) } })).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ preferences: { allergyAcknowledged: "true" } })).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(payload({ quoteSignature: undefined })).success, false, "the quote signature is required");
});

test("every plan rejection uses the agreed code and HTTP status", () => {
  assertRejects(() => resolve(payload(), { ...rows(), plans: new Map() }), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload(), rows({ plan: { status: "hidden" } })), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload(), rows({ plan: { status: "sold_out" } })), "MEAL_PLAN_SOLD_OUT", 409);
  const complete = rows().itemsByPlan.get(IDs.plan);
  const withItems = (items) => rows({ items });
  assertRejects(() => resolve(payload(), withItems(complete.slice(1))), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload(), withItems([...complete.slice(1), complete[1]])), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload(), withItems([...complete.slice(1), { ...complete[0], day_number: 3 }])), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload(), withItems([...complete.slice(1), { ...complete[0], meal_slot: "lunch" }])), "MEAL_PLAN_NOT_AVAILABLE", 409);
  assertRejects(() => resolve(payload({ startDate: "2026-12-02" })), "INVALID_START_DATE", 422);
  assertRejects(() => resolve(payload({ startDate: "2027-01-02" })), "INVALID_START_DATE", 422);
  assert.equal(resolve(payload({ startDate: "2027-01-01" })).plan.endDate, "2027-01-02");
  // Meal Plan v2: the deprecated plan price is not needed to sell a plan.
  assert.equal(resolve(payload(), rows({ plan: { price_kobo: null } })).pricing.subtotalKobo, 2_700_000);
  // A selected allergen with no safe swap blocks the order; it is never acknowledged away.
  const noYam = rows({ products: [
    productRow({ id: IDs.oats, name: "Oat Bowl", price_kobo: 600_000, allergens: ["dairy"], meal_slots: ["breakfast"] }),
    productRow({ id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", price_kobo: null, meal_slots: ["dinner"] }),
  ] });
  assertRejects(() => resolve(payload({ preferences: { allergies: ["dairy"], allergyAcknowledged: true } }), noYam), "MEAL_PLAN_NO_SAFE_ALTERNATIVE", 422);
});

test("selected allergens are swapped using product and option allergens on the server", () => {
  // Egg comes only from the Rice option: the same meal's Beans option replaces it.
  const egg = resolve(payload({ preferences: { allergies: ["egg"] } }));
  assert.deepEqual(egg.items.map((item) => [item.mealSlot, item.configuration.productId, item.configuration.variantId, item.substitution?.variantName ?? null]), [
    ["breakfast", IDs.oats, null, null],
    ["dinner", IDs.bowl, IDs.beans, "Rice"],
    ["breakfast", IDs.oats, null, null],
    ["dinner", IDs.bowl, IDs.beans, "Rice"],
  ]);
  assert.deepEqual([...egg.items[1].substitution.allergens], ["egg"]);
  assert.equal(egg.pricing.substitutionCount, 2);
  assert.deepEqual([...egg.plan.allergens], ["dairy"]);
  assert.deepEqual(egg.allergy, { conflicts: [], guidanceRequired: false });

  // Dairy is in the Oat Bowl: another breakfast-tagged meal replaces it.
  const dairy = resolve(payload({ preferences: { allergies: ["dairy"] } }));
  assert.deepEqual(dairy.items.filter((item) => item.substitution).map((item) => [item.configuration.productId, item.substitution.productName]), [
    [IDs.yam, "Oat Bowl"],
    [IDs.yam, "Oat Bowl"],
  ]);

  const safe = resolve(payload({ preferences: { allergies: ["fish", "peanut"] } }));
  assert.equal(safe.pricing.substitutionCount, 0);
  assert.deepEqual([...safe.plan.allergens], ["dairy", "egg"]);
  // A meal or option missing from the catalog is never treated as allergen-free.
  assertRejects(() => resolve(payload(), rows({ variants: [] })), "MEAL_PLAN_MEAL_UNAVAILABLE", 409);
});

test("only other allergies need the acknowledgement; selected allergens never do", () => {
  // Conflicting selected allergens are swapped with no acknowledgement...
  const swapped = resolve(payload({ preferences: { allergies: ["egg", "dairy"] } }));
  assert.equal(swapped.allergy.guidanceRequired, false);
  assert.equal(swapped.pricing.substitutionCount, 4);
  // ...and an acknowledgement does not keep the unsafe meals.
  const acknowledged = resolve(payload({ preferences: { allergies: ["egg", "dairy"], allergyAcknowledged: true } }));
  assert.ok(acknowledged.items.every((item) => item.configuration.productId !== IDs.oats && item.configuration.variantId !== IDs.rice));

  assert.throws(() => resolve(payload({ preferences: { otherAllergies: "  sesame oil  " } })), (error) => {
    assert.equal(error.code, "ALLERGY_ACKNOWLEDGEMENT_REQUIRED");
    assert.equal(error.status, 422);
    assert.match(error.message, /can't automatically check your other allergies/);
    assert.match(error.message, /\+234 907 601 0745/);
    assert.equal(error.details[0].path, "preferences.allergyAcknowledged");
    return true;
  });
  const other = resolve(payload({ preferences: { otherAllergies: "  sesame oil  ", allergyAcknowledged: true } }));
  assert.equal(other.preferences.otherAllergies, "sesame oil");
  assert.equal(other.allergy.guidanceRequired, true);
  assert.deepEqual([...other.allergy.conflicts], []);
});

test("the engine loads the plan's meals, charges the calculated price, and stores the answers", async () => {
  const { response, items, snapshot } = await runEngine(payload({
    preferences: { goal: "lose_weight", allergies: ["soy", "dairy"], otherAllergies: " mango ", allergyAcknowledged: true },
  }));
  // Schedule comes from the database, expanded by day then breakfast/lunch/dinner/snack;
  // the dairy Oat Bowl is swapped for Yam Porridge.
  assert.deepEqual(items.map((item) => [item.scheduledFor, item.mealSlot, item.configuration.productId, item.configuration.variantId]), [
    ["2026-12-03", "breakfast", IDs.yam, null],
    ["2026-12-03", "dinner", IDs.bowl, IDs.rice],
    ["2026-12-04", "breakfast", IDs.yam, null],
    ["2026-12-04", "dinner", IDs.bowl, IDs.rice],
  ]);
  assert.ok(items.every(({ configuration }) => configuration.quantity === 1 && configuration.addonIds.length === 0));

  // Meals add up to 2 × (5,500 + 9,000) = ₦29,000; 10% off = ₦26,100.
  assert.deepEqual(snapshot.items.map((item) => item.unit_base_price_kobo), [550_000, 900_000, 550_000, 900_000]);
  assert.equal(snapshot.order.meal_plan_meals_total_kobo, 2_900_000);
  assert.equal(snapshot.order.meal_plan_discount_kobo, 290_000);
  assert.equal(snapshot.order.meal_plan_discount_bps_applied, 1000);
  assert.equal(snapshot.order.meal_plan_substitution_count, 2);
  assert.equal(snapshot.order.subtotal_kobo, 2_610_000);
  // A 2-day plan pays the ₦2,000 zone fee for each day.
  assert.equal(snapshot.order.delivery_fee_kobo, 400_000);
  assert.equal(snapshot.order.total_kobo, 3_010_000);
  assert.equal(snapshot.order.total_calories, 2_140);
  assert.deepEqual(snapshot.items.map((item) => [item.replaced_product_name, item.substitution_allergens]), [
    ["Oat Bowl", ["dairy"]], [null, []], ["Oat Bowl", ["dairy"]], [null, []],
  ]);
  assert.deepEqual({
    id: snapshot.order.meal_plan_id,
    name: snapshot.order.meal_plan_name,
    goal: snapshot.order.customer_goal,
    allergies: snapshot.order.customer_allergies,
    other: snapshot.order.customer_allergies_other,
    acknowledged: snapshot.order.allergy_acknowledged,
    start: snapshot.order.meal_plan_start_date,
    end: snapshot.order.meal_plan_end_date,
  }, { id: IDs.plan, name: "Nuede Lean", goal: "lose_weight", allergies: ["dairy", "soy"], other: "mango", acknowledged: true, start: "2026-12-03", end: "2026-12-04" });

  assert.equal(response.subtotalKobo, 2_610_000);
  assert.equal(response.deliveryFeeKobo, 400_000);
  assert.equal(response.totalKobo, 3_010_000);
  assert.deepEqual(Object.keys(response.mealPlan).sort(), [
    "appliedDiscountBps", "discountKobo", "durationDays", "endDate", "goal", "id", "mealsTotalKobo", "name", "startDate", "substitutions", "subtotalKobo",
  ]);
  assert.equal(response.mealPlan.mealsTotalKobo, 2_900_000);
  assert.equal(response.mealPlan.substitutions.length, 2);
  assert.deepEqual(response.allergies, { declared: ["dairy", "soy"], other: "mango", guidanceRequired: true, acknowledged: true });
  assert.deepEqual(response.schedule.days.map((day) => Object.keys(day.slots)), [["breakfast", "dinner"], ["breakfast", "dinner"]]);
  assert.equal(response.schedule.days[1].slots.dinner.variantName, "Rice");
});

test("an unorderable plan meal or swap becomes MEAL_PLAN_MEAL_UNAVAILABLE; zone and payment errors pass through", async () => {
  for (const context of [catalog({ oatsStatus: "sold_out" }), catalog({ oatsStatus: "hidden" }), catalog({ riceStatus: "sold_out" })]) {
    await assert.rejects(runEngine(payload(), { context }), (error) => {
      assert.equal(error.code, "MEAL_PLAN_MEAL_UNAVAILABLE");
      assert.equal(error.message, "One of the meals in this plan is currently unavailable");
      assert.equal(error.status, 409);
      return true;
    });
  }
  // A swapped-in meal goes through the same availability checks.
  await assert.rejects(runEngine(payload({ preferences: { allergies: ["dairy"] } }), { context: catalog({ yamStatus: "sold_out" }) }), { code: "MEAL_PLAN_MEAL_UNAVAILABLE" });
  await assert.rejects(runEngine(payload(), { context: catalog({ whatsappEnabled: false }) }), { code: "PAYMENT_METHOD_DISABLED" });
  await assert.rejects(runEngine(payload(), { loaded: rows({ plan: { status: "sold_out" } }), sign: false }), { code: "MEAL_PLAN_SOLD_OUT" });
});

test("loadFixedMealPlan reads the plan with the trusted client in a fixed number of queries and stops early for unsellable plans", async () => {
  const plan = { id: IDs.plan, name: "Nuede Lean", status: "available", price_kobo: null, duration_days: 2, included_slots: ["breakfast", "dinner"] };
  const items = [1, 2].flatMap((day) => [
    { meal_plan_id: IDs.plan, day_number: day, meal_slot: "breakfast", product_id: IDs.oats, variant_id: null },
    { meal_plan_id: IDs.plan, day_number: day, meal_slot: "dinner", product_id: IDs.bowl, variant_id: IDs.rice },
  ]);
  const products = [
    productRow({ id: IDs.oats, name: "Oat Bowl", price_kobo: 600_000, allergens: ["dairy"], meal_slots: ["breakfast"] }),
    productRow({ id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", price_kobo: null, meal_slots: ["dinner"] }),
  ];
  const variants = [{ id: IDs.rice, product_id: IDs.bowl, name: "Rice", status: "available", price_kobo: 900_000, calories: 650, sort_order: 0, allergens: ["egg"], allergens_confirmed: true }];
  const responses = {
    meal_plans: { data: [plan], error: null },
    meal_plan_items: { data: items, error: null },
    products: { data: products, error: null },
    product_variants: { data: variants, error: null },
    meal_costs: { data: [], error: null },
    meal_plan_pricing_settings: { data: { discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null }, error: null },
  };
  const calls = [];
  const loaded = buildMealPlanQuoteContext({ plans: [plan], items, products, variants, costs: [], settings: responses.meal_plan_pricing_settings.data });
  const request = checkoutSubmissionSchema.parse(signed(payload(), loaded));
  const result = await loadFixedMealPlan(fakeClient(responses, calls), request, { now: NOW });
  assert.equal(result.pricing.subtotalKobo, 3_000_000);
  assert.deepEqual([...result.plan.includedSlots], ["breakfast", "dinner"]);
  assert.deepEqual(calls.filter(({ op }) => op === "select").map(({ table }) => table).sort(), [
    "meal_costs", "meal_plan_items", "meal_plan_pricing_settings", "meal_plans", "product_variants", "products", "products",
  ]);
  assert.deepEqual(calls.find(({ table, op }) => table === "products" && op === "in").values, [IDs.oats, IDs.bowl]);

  const hiddenCalls = [];
  const hidden = fakeClient({ ...responses, meal_plans: { data: [{ ...plan, status: "hidden" }], error: null } }, hiddenCalls);
  await assert.rejects(loadFixedMealPlan(hidden, request, { now: NOW }), { code: "MEAL_PLAN_NOT_AVAILABLE" });
  assert.ok(!hiddenCalls.some(({ table }) => ["products", "meal_costs", "meal_plan_pricing_settings"].includes(table)), "no catalog or pricing read for a hidden plan");

  const broken = fakeClient({ ...responses, meal_plans: { data: null, error: { message: "boom" } } });
  await assert.rejects(loadFixedMealPlan(broken, request, { now: NOW }), (error) => error.code === "ORDER_CREATION_FAILED" && error.status === 500 && !/boom/.test(error.message));
});

test("WhatsApp puts the plan, goal, allergy block and swaps at the top, and itemises the plan price", async () => {
  const candidate = payload({ preferences: { allergies: ["egg", "dairy"], otherAllergies: "mango", allergyAcknowledged: true } });
  const order = await createWhatsappOrder(signed(candidate), null, {
    recipient: "+2348000000000",
    createOrder: async () => (await runEngine(candidate)).response,
  });
  const message = order.whatsapp.message;
  const lines = message.split("\n");
  assert.equal(lines[0], "Nuede Order NUE-003001");
  assert.equal(lines[2], "Meal plan: Nuede Lean · 2 days · Thu 3 Dec – Fri 4 Dec");
  assert.equal(lines[3], "Goal: Lose weight or get leaner");
  assert.deepEqual(lines.slice(5, 9), [
    "⚠️ ALLERGIES — PLEASE CHECK",
    "Declared: Dairy, Eggs",
    "Other: mango",
    "Allergy guidance acknowledged: Yes",
  ]);
  assert.deepEqual(lines.slice(10, 15), [
    "Meal swaps for your allergies",
    "Day 1 · Breakfast: Yam Porridge (swapped from Oat Bowl – dairy)",
    "Day 1 · Dinner: Build a Bowl — Beans (swapped from Build a Bowl — Rice – eggs)",
    "Day 2 · Breakfast: Yam Porridge (swapped from Oat Bowl – dairy)",
    "Day 2 · Dinner: Build a Bowl — Beans (swapped from Build a Bowl — Rice – eggs)",
  ]);
  assert.ok(message.indexOf("ALLERGIES") < message.indexOf("Schedule"));
  assert.match(message, /Thursday, 3 December 2026\nBreakfast: Yam Porridge \(swapped\)\n {2}Quantity: 1\nDinner: Build a Bowl — Beans \(swapped\)/);
  // Meals: 2 × (5,500 + 8,500) = ₦28,000; 10% off = ₦25,200.
  assert.match(message, /Meals total: ₦28,000\nMeal plan discount \(10%\): −₦2,800\nPlan price: ₦25,200\nDelivery fee: ₦4,000 \(₦2,000 × 2 days\)\nTotal: ₦29,200/);
  assert.doesNotMatch(message, /cost|margin|cost_missing|discount_capped/i);
  assert.equal(new URL(order.whatsapp.url).searchParams.get("text"), message);

  const none = buildWhatsappMessage((await runEngine(payload({ preferences: { goal: null, allergies: ["fish"] } }))).response);
  // Fish is declared but not in the plan, so nothing is swapped and no acknowledgement was needed.
  assert.match(none, /⚠️ ALLERGIES — PLEASE CHECK\nDeclared: Fish\nAllergy guidance acknowledged: Not required\n\nSchedule/);
  assert.match(none, /Goal: Not given/);
  const empty = buildWhatsappMessage((await runEngine(payload(), { loaded: rows({ settings: { discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null } }) })).response);
  assert.match(empty, /⚠️ ALLERGIES — PLEASE CHECK\nNone declared\nAllergy guidance acknowledged: Not required/);
  // With no discount, there is no discount line.
  assert.match(empty, /Meals total: ₦30,000\nPlan price: ₦30,000\nDelivery fee/);
});

test("cart orders keep their pipeline, message and empty allergy columns", async () => {
  const cart = checkoutSubmissionSchema.parse({
    orderType: "cart",
    customer: payload().customer,
    deliveryZoneId: IDs.zone,
    paymentMethod: "whatsapp",
    items: [{ productId: IDs.oats, variantId: null, addonIds: [], quantity: 2 }],
  });
  assert.equal(flattenOrderItems(cart).length, 1);
  assert.throws(() => flattenOrderItems(checkoutSubmissionSchema.parse(payload())), TypeError);
  let mealPlanLoaded = false;
  let snapshot;
  const response = await createAuthoritativeOrder(cart, null, {
    loadMealPlan: async () => { mealPlanLoaded = true; },
    loadContext: async () => catalog(),
    persist: async (_client, captured) => {
      snapshot = captured;
      return { order_id: "70000000-0000-4000-8000-000000000032", order_reference: "NUE-003002", created_at: NOW.toISOString(), payment_status: "unpaid", fulfilment_status: "pending" };
    },
  });
  assert.equal(mealPlanLoaded, false);
  assert.equal(snapshot.order.subtotal_kobo, 1_200_000);
  assert.deepEqual(snapshot.order.customer_allergies, []);
  assert.equal(snapshot.order.meal_plan_id, null);
  assert.equal(snapshot.order.allergy_acknowledged, false);
  // Meal Plan v2 fields never appear on a cart order's payload.
  assert.ok(!Object.keys(snapshot.order).some((key) => key.startsWith("meal_plan_") && !["meal_plan_id", "meal_plan_name", "meal_plan_start_date", "meal_plan_end_date"].includes(key)));
  assert.ok(snapshot.items.every((item) => !("replaced_product_id" in item) && !("substitution_allergens" in item)));
  assert.equal(response.mealPlan, null);
  assert.equal(response.allergies, null);
  assert.equal(response.schedule, null);
  const message = buildWhatsappMessage(response);
  assert.doesNotMatch(message, /ALLERGIES|Meal plan|Goal:|Meals total|Plan price/);
  assert.match(message, /^Nuede Order NUE-003002\n\nItems\n1\. Oat Bowl\n {3}Quantity: 2/);
  assert.match(message, /Subtotal: ₦12,000/);
});

test("Cycle 3 source keeps meal lists and prices out of the browser contract", async () => {
  const engine = await read("supabase/functions/_shared/order/engine.js");
  const request = await read("supabase/functions/_shared/order/request.js");
  const quote = await read("supabase/functions/_shared/order/mealPlanQuote.js");
  const checkout = await read("packages/validation/src/checkout.js");
  assert.match(engine, /loadFixedMealPlan/);
  assert.match(engine, /validateMealPlanContext/);
  assert.doesNotMatch(request, /request\.days|MEAL_SLOTS/);
  // Meal Plan v2: plans and their schedules are read by the shared quote loader.
  assert.match(quote, /from\("meal_plans"\)/);
  assert.match(quote, /from\("meal_plan_items"\)/);
  assert.doesNotMatch(checkout, /plannerConfigurationSchema|plannerDurationSchema|days:/);
  assert.match(checkout, /preferences: mealPlanPreferencesSchema/);
  assert.match(checkout, /quoteSignature: mealPlanQuoteSignatureSchema/);
});

test("analytics migration excludes plan meals from meal revenue and reports plan sales (PGlite)", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  // A focused stand-in for the tables the analytics views read. The views and
  // RPC under test are the real migration files, not copies.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema private;
    create function private.is_active_admin() returns boolean language sql stable as $$
      select current_setting('nuede_test.active_admin', true) = 'true';
    $$;
    create table public.orders (
      id uuid primary key, order_reference text, order_type text, payment_method text,
      payment_status text, fulfilment_status text default 'pending', delivery_zone_id uuid,
      delivery_zone_name text, subtotal_kobo bigint, delivery_fee_kobo bigint, total_kobo bigint,
      created_at timestamptz default '2026-12-01T10:00:00Z', meal_plan_id uuid, meal_plan_name text,
      paid_at timestamptz
    );
    create table public.order_items (
      id uuid primary key, order_id uuid, product_id uuid, product_name text, variant_id uuid,
      variant_name text, unit_base_price_kobo bigint, quantity integer
    );
    create table public.order_item_addons (order_item_id uuid, addon_id uuid, addon_name text, unit_price_kobo bigint);
    -- Simplified eligibility (paid orders); the real view is unchanged by Cycle 3.
    create view private.analytics_eligible_sales as
      select id as order_id, order_reference, order_type, payment_method, delivery_zone_id,
        delivery_zone_name, subtotal_kobo, delivery_fee_kobo, total_kobo as revenue_kobo, paid_at,
        (paid_at at time zone 'Africa/Lagos')::date as sale_date
      from public.orders where payment_status = 'paid';
  `);
  const cycle16 = await read("supabase/migrations/20260903000500_add_first_party_sales_analytics.sql");
  await db.exec(cycle16.slice(cycle16.indexOf("create or replace view private.daily_sales"), cycle16.indexOf("revoke all on private.analytics_eligible_sales")));
  const migration = await read("supabase/migrations/20261103000200_meal_plan_sales_analytics.sql");
  await db.exec(migration);

  await db.exec(`
    insert into public.orders values
      ('31000000-0000-4000-8000-000000000001','NUE-C3-CART','cart','paystack','paid','pending',null,'Central',900000,100000,1000000,default,null,null,'2026-12-02T10:00:00Z'),
      ('31000000-0000-4000-8000-000000000002','NUE-C3-PLAN-A','meal_plan','paystack','paid','pending',null,'Central',2500000,200000,2700000,default,'${IDs.plan}','Nuede Lean','2026-12-02T11:00:00Z'),
      ('31000000-0000-4000-8000-000000000003','NUE-C3-PLAN-B','meal_plan','whatsapp','paid','pending',null,'Central',2500000,200000,2700000,default,'${IDs.plan}','Nuede Lean','2026-12-03T11:00:00Z'),
      ('31000000-0000-4000-8000-000000000004','NUE-C3-PLAN-UNPAID','meal_plan','whatsapp','unpaid','pending',null,'Central',2500000,200000,2700000,default,'${IDs.plan}','Nuede Lean',null),
      ('31000000-0000-4000-8000-000000000005','NUE-C3-OLD-PLAN','meal_plan','paystack','paid','pending',null,'Central',1000000,0,1000000,default,null,null,'2026-12-02T12:00:00Z');
    insert into public.order_items values
      ('32000000-0000-4000-8000-000000000001','31000000-0000-4000-8000-000000000001','${IDs.oats}','Oat Bowl',null,null,450000,2),
      ('32000000-0000-4000-8000-000000000002','31000000-0000-4000-8000-000000000002','${IDs.oats}','Oat Bowl',null,null,600000,1),
      ('32000000-0000-4000-8000-000000000003','31000000-0000-4000-8000-000000000002','${IDs.bowl}','Build a Bowl','${IDs.rice}','Rice',900000,1),
      ('32000000-0000-4000-8000-000000000004','31000000-0000-4000-8000-000000000003','${IDs.bowl}','Build a Bowl','${IDs.rice}','Rice',900000,1);
    insert into public.order_item_addons values
      ('32000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','Sauce',50000),
      ('32000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000001','Sauce',50000);
  `);

  const products = (await db.query("select product_name, quantity_sold::int, revenue_kobo::int from private.product_sales order by product_name")).rows;
  assert.deepEqual(products, [{ product_name: "Oat Bowl", quantity_sold: 2, revenue_kobo: 900000 }], "only the cart line counts as meal revenue");
  assert.equal((await db.query("select count(*)::int as n from private.variant_sales")).rows[0].n, 0, "plan variants are excluded");
  assert.deepEqual((await db.query("select quantity_sold::int, revenue_kobo::int from private.addon_sales")).rows, [{ quantity_sold: 2, revenue_kobo: 100000 }]);

  await db.exec("set nuede_test.active_admin = 'true'");
  const payload = (await db.query("select public.get_admin_sales_analytics('2026-12-01', '2026-12-03') as result")).rows[0].result;
  assert.deepEqual(payload.meal_plan_sales, [
    { meal_plan_id: IDs.plan, meal_plan_name: "Nuede Lean", paid_orders: 2, revenue_kobo: "5400000" },
    { meal_plan_id: null, meal_plan_name: "Unnamed meal plan", paid_orders: 1, revenue_kobo: "1000000" },
  ]);
  const planTypeRevenue = payload.order_type_sales.find(({ order_type }) => order_type === "meal_plan").revenue_kobo;
  assert.equal(planTypeRevenue, "6400000", "per-plan rows reconcile with order_type_sales");
  assert.deepEqual(payload.product_sales.map(({ product_name }) => product_name), ["Oat Bowl"]);
  assert.equal(payload.summary.revenue_kobo, "7400000");
  assert.equal(payload.range.timezone, "Africa/Lagos");
  for (const key of ["daily_sales", "variant_sales", "addon_sales", "delivery_zone_sales", "payment_method_sales", "order_activity"]) assert.ok(key in payload, key);
  assert.deepEqual((await db.query("select public.get_admin_sales_analytics('2026-12-03', '2026-12-03') as r")).rows[0].r.meal_plan_sales, [
    { meal_plan_id: IDs.plan, meal_plan_name: "Nuede Lean", paid_orders: 1, revenue_kobo: "2700000" },
  ], "Lagos date range filters plan sales");

  await db.exec("set nuede_test.active_admin = 'false'");
  await assert.rejects(db.query("select public.get_admin_sales_analytics('2026-12-01', '2026-12-03')"), /ADMIN_ACCESS_REQUIRED/);
  const grants = (await db.query(`select
    has_function_privilege('anon', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE') as anon_exec,
    has_function_privilege('authenticated', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE') as auth_exec,
    has_table_privilege('authenticated', 'private.meal_plan_sales', 'SELECT') as auth_view`)).rows[0];
  assert.deepEqual(grants, { anon_exec: false, auth_exec: true, auth_view: false });
});
