import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAuthoritativeOrder } from "../supabase/functions/_shared/order/engine.js";
import { resolveFixedMealPlan } from "../supabase/functions/_shared/order/mealPlan.js";
import { buildMealPlanQuoteContext, loadMealPlanQuoteContext, quoteMealPlan } from "../supabase/functions/_shared/order/mealPlanQuote.js";
import { createWhatsappOrder, handleCreateWhatsappOrderRequest } from "../supabase/functions/create-whatsapp-order/handler.js";
import { createPaystackCheckout, handleInitializePaystackRequest } from "../supabase/functions/initialize-paystack/handler.js";
import { handleQuoteMealPlanRequest } from "../supabase/functions/quote-meal-plan/handler.js";
import { createLoaderClient, openSupabaseChain, queryAs } from "./pglite-supabase-chain.mjs";
import { findCostTokens, scanForCostTokens, SERVER_ONLY_COST_TOKENS, storefrontCostBoundaryDirectories } from "./storefront-cost-boundary.mjs";

// Meal Plan v2, Cycle 12: hardening. The database checks replay the REAL
// migration chain and seed in PGlite (scripts/pglite-supabase-chain.mjs); they
// are strong local evidence but not a substitute for `npm run db:test` and
// `npm run test:security:cycle3` on real Supabase.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

/** Any public key or value that would reveal cost, margin or pricing-rule data. */
const PUBLIC_LEAK = /cost|margin|pricing_?flags|min_?price|discount_capped|below_margin|cost_missing|min_price_per_meal|minMarginBps|marginChecked/i;

// ---------------------------------------------------------------------------
// 12.2 Database boundary on the real migration chain
// ---------------------------------------------------------------------------

test("anon cannot read or write cost, pricing or v2 order data on the replayed migration chain", async (t) => {
  const db = await openSupabaseChain({ seed: true });
  t.after(() => db.close());
  const denied = async (role, sql, label, options) => {
    const result = await queryAs(db, role, sql, [], options);
    assert.ok(result.error, `${label}: expected a permission error, got ${JSON.stringify(result.rows)}`);
    assert.equal(result.error.code, "42501", `${label}: ${result.error.message}`);
  };

  await t.test("cost prices and pricing settings are closed to guests", async () => {
    for (const sql of [
      "select * from public.meal_costs",
      "select cost_kobo from public.meal_costs",
      "select * from public.meal_plan_pricing_settings",
      "select min_margin_bps from public.meal_plan_pricing_settings",
      "select discount_bps from public.meal_plan_pricing_settings",
    ]) await denied("anon", sql, sql);
    for (const sql of [
      "insert into public.meal_costs (product_id, cost_kobo) select id, 1 from public.products limit 1",
      "update public.meal_costs set cost_kobo = 0",
      "delete from public.meal_costs",
      "update public.meal_plan_pricing_settings set discount_bps = 5000",
    ]) await denied("anon", sql, sql);
  });

  await t.test("the new order and order-item columns are not publicly readable", async () => {
    for (const sql of [
      "select meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied from public.orders",
      "select meal_plan_cost_total_kobo from public.orders",
      "select meal_plan_pricing_flags from public.orders",
      "select meal_plan_substitution_count from public.orders",
      "select replaced_product_id, replaced_variant_id, replaced_product_name, replaced_variant_name, substitution_allergens from public.order_items",
      "select * from private.meal_plan_sales",
    ]) await denied("anon", sql, sql);
  });

  await t.test("admin RPCs and the order writer cannot be executed by guests", async () => {
    for (const sql of [
      "select public.get_admin_sales_analytics(current_date - 30, current_date)",
      "select * from public.list_admin_orders(null, null, null, null, null, null, null, 25, 0)",
      "select public.create_order_atomic('{}'::jsonb, '[]'::jsonb)",
    ]) await denied("anon", sql, sql);
  });

  await t.test("no guest-readable column anywhere carries cost, margin or pricing-rule data", async () => {
    const { rows } = await db.query(`
      select c.relname as relation, a.attname as column_name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f')
        and has_column_privilege('anon', c.oid, a.attnum, 'SELECT')`);
    assert.ok(rows.some((row) => row.relation === "products" && row.column_name === "meal_slots"), "positive control: guests read meal_slots");
    assert.ok(rows.some((row) => row.relation === "product_variants" && row.column_name === "allergens_confirmed"), "positive control: guests read option confirmation");
    const leaked = rows.filter((row) => PUBLIC_LEAK.test(row.column_name) || /cost|pricing_settings/.test(row.relation));
    assert.deepEqual(leaked, [], "guest-readable cost/margin columns");
    const functions = await db.query(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and has_function_privilege('anon', p.oid, 'EXECUTE')
        and p.proname ~ '(cost|margin|pricing|admin|create_order)'`);
    assert.deepEqual(functions.rows, [], "guest-executable cost/pricing/admin functions");
  });

  await t.test("signed-in users who are not active admins see no costs or settings", async () => {
    const subject = "12000000-0000-4000-8000-000000000001";
    for (const table of ["meal_costs", "meal_plan_pricing_settings"]) {
      const result = await queryAs(db, "authenticated", `select * from public.${table}`, [], { subject });
      assert.deepEqual(result.rows, [], `${table} for a non-admin`);
    }
  });

  await t.test("an active admin can still read both (positive control)", async () => {
    const subject = "12000000-0000-4000-8000-000000000002";
    await db.query("insert into auth.users (id, email) values ($1, 'c12-owner@example.com')", [subject]);
    await db.query("insert into public.admin_users (id, email, role, is_active) values ($1, 'c12-owner@example.com', 'owner', true)", [subject]);
    const costs = await queryAs(db, "authenticated", "select count(*)::int as n from public.meal_costs", [], { subject });
    assert.ok(costs.rows[0].n > 0, "seeded costs readable by the owner");
    const settings = await queryAs(db, "authenticated", "select discount_bps, min_margin_bps from public.meal_plan_pricing_settings", [], { subject });
    assert.deepEqual(settings.rows, [{ discount_bps: 1000, min_margin_bps: 2000 }]);
  });

  await t.test("cost and pricing tables are not broadcast over Realtime", async () => {
    const { rows } = await db.query("select tablename from pg_publication_tables where pubname = 'supabase_realtime'");
    const names = rows.map((row) => row.tablename);
    assert.ok(names.includes("products"), "positive control: products are published");
    for (const table of ["meal_costs", "meal_plan_pricing_settings", "orders", "order_items"]) assert.ok(!names.includes(table), `${table} must not be in Realtime`);
  });

  await t.test("the quote loader reads the seeded catalog through SQL with the same result shape", async () => {
    // Publish one seeded plan with a full schedule (as the service role would),
    // then run the real loader over SQL. Only proves the loader's queries work
    // against the real schema; PostgREST itself is not involved.
    const plan = (await db.query("select id, duration_days, included_slots from public.meal_plans where slug = 'nuede-lean'")).rows[0];
    const meal = (await db.query("select id from public.products where product_type = 'standard' and status = 'available' and price_kobo is not null order by sort_order limit 1")).rows[0];
    assert.ok(meal, "the seed has an available, priced standard meal");
    await db.query("update public.products set allergens_confirmed = true where id = $1", [meal.id]);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", ["12000000-0000-4000-8000-000000000002"]);
    await db.query("select public.save_meal_plan_schedule($1, 1, array['lunch'], $2::jsonb)", [plan.id, JSON.stringify([{ day_number: 1, meal_slot: "lunch", product_id: meal.id, variant_id: null }])]);
    await db.query("update public.meal_plans set status = 'available' where id = $1", [plan.id]);
    const context = await loadMealPlanQuoteContext(createLoaderClient(db), [plan.id]);
    const result = quoteMealPlan(context, context.plans.get(plan.id), []);
    assert.equal(result.substitution.items.length, 1);
    assert.equal(result.pricing.mealsTotalKobo, Number((await db.query("select price_kobo from public.products where id = $1", [meal.id])).rows[0].price_kobo));
    assert.match(result.quoteSignature, /^[0-9a-f]{8}$/);
  });
});

// ---------------------------------------------------------------------------
// 12.2 Public responses never carry cost or margin data
// ---------------------------------------------------------------------------

const IDs = Object.freeze({
  plan: "6c000000-0000-4000-8000-000000000001",
  creamy: "2c000000-0000-4000-8000-000000000001",
  salad: "2c000000-0000-4000-8000-000000000002",
  bowl: "2c000000-0000-4000-8000-000000000003",
  rice: "3c000000-0000-4000-8000-000000000001",
  zone: "5c000000-0000-4000-8000-000000000001",
});
const NOW = new Date("2026-12-02T08:00:00Z");

/** Rows where a 20% margin rule caps the 10% discount for a dairy customer. */
function rows() {
  const product = (overrides) => ({ product_type: "standard", status: "available", calories: 600, sort_order: 0, default_variant_id: null, allergens: [], allergens_confirmed: true, meal_slots: [], category: { is_enabled: true }, ...overrides });
  return {
    plans: [{ id: IDs.plan, name: "Nuede Lean", status: "available", duration_days: 1, included_slots: ["lunch", "dinner"] }],
    items: [
      { meal_plan_id: IDs.plan, day_number: 1, meal_slot: "lunch", product_id: IDs.creamy, variant_id: null },
      { meal_plan_id: IDs.plan, day_number: 1, meal_slot: "dinner", product_id: IDs.bowl, variant_id: IDs.rice },
    ],
    products: [
      product({ id: IDs.creamy, name: "Creamy Chicken", price_kobo: 500_000, allergens: ["dairy"], meal_slots: ["lunch"] }),
      product({ id: IDs.salad, name: "Chicken Salad Bowl", price_kobo: 450_000, meal_slots: ["lunch"], sort_order: 1 }),
      product({ id: IDs.bowl, name: "Build a Bowl", product_type: "grouped", price_kobo: null, meal_slots: ["dinner"], sort_order: 2 }),
    ],
    variants: [{ id: IDs.rice, product_id: IDs.bowl, name: "Rice", status: "available", price_kobo: 600_000, calories: 650, sort_order: 0, allergens: ["egg"], allergens_confirmed: true }],
    costs: [{ product_id: IDs.creamy, variant_id: null, cost_kobo: 300_000 }, { product_id: IDs.salad, variant_id: null, cost_kobo: 400_000 }, { product_id: null, variant_id: IDs.rice, cost_kobo: 420_000 }],
    settings: { discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: 100_000 },
  };
}

function orderContext(data) {
  return {
    products: data.products.map((row) => ({ id: row.id, name: row.name, product_type: row.product_type, price_kobo: row.price_kobo, calories: row.calories, protein_g: null, carbohydrates_g: null, fat_g: null, status: row.status, requires_variant_selection: false, default_variant_id: row.default_variant_id })),
    variants: data.variants.map((row) => ({ id: row.id, product_id: row.product_id, name: row.name, price_kobo: row.price_kobo, calories: row.calories, protein_g: null, carbohydrates_g: null, fat_g: null, status: row.status })),
    addons: [], assignments: [],
    deliveryZone: { id: IDs.zone, name: "Central", fee_kobo: 150_000, is_active: true },
    checkoutSettings: { paystack_enabled: true, whatsapp_enabled: true },
  };
}

function candidate(paymentMethod, quoteSignature) {
  return {
    orderType: "meal_plan",
    customer: { fullName: "Ada Okafor", phone: "08000000000", email: "ada@example.com", address: "14 Quiet Street, Abuja", landmark: "" },
    deliveryZoneId: IDs.zone, paymentMethod, mealPlanId: IDs.plan, startDate: "2026-12-03",
    preferences: { goal: null, allergies: ["dairy"], otherAllergies: "", allergyAcknowledged: false },
    quoteSignature,
  };
}

/** The real engine on in-memory rows; only I/O is injected. */
function engine(context) {
  return (request, client, overrides = {}) => createAuthoritativeOrder(request, client, {
    loadMealPlan: async (_client, parsed) => resolveFixedMealPlan(parsed, context, { now: NOW }),
    loadContext: async () => orderContext(rows()),
    persist: async () => ({ order_id: "7c000000-0000-4000-8000-000000000001", order_reference: "NUE-012001", created_at: NOW.toISOString(), payment_status: "unpaid", fulfilment_status: "pending" }),
    ...overrides,
  });
}

test("quote, WhatsApp and Paystack responses carry the price lines but no cost, margin or flag data", async () => {
  const context = buildMealPlanQuoteContext(rows());
  const internal = quoteMealPlan(context, context.plans.get(IDs.plan), ["dairy"]);
  assert.deepEqual(internal.pricing.flags, ["discount_capped_by_margin"], "fixture really exercises the margin rule");
  assert.ok(internal.pricing.costTotalKobo > 0, "fixture really has costs");
  assert.equal(internal.substitution.substitutionCount, 1, "fixture really swaps a meal");

  const noLimit = async () => true;
  const quoteResponse = await handleQuoteMealPlanRequest(new Request("https://test.invalid", { method: "POST", body: JSON.stringify({ mealPlanIds: [IDs.plan], allergies: ["dairy"] }) }), {
    client: null, rateLimit: noLimit, logger: { error() {} },
    createQuotes: (body, client) => import("../supabase/functions/quote-meal-plan/handler.js").then(({ quoteMealPlans }) => quoteMealPlans(body, client, { loadContext: async () => context })),
  });
  const quoteText = await quoteResponse.text();
  assert.equal(quoteResponse.status, 200);
  assert.match(quoteText, /"discountKobo":/);
  assert.doesNotMatch(quoteText, PUBLIC_LEAK);

  const createOrder = engine(context);
  const whatsappResponse = await handleCreateWhatsappOrderRequest(new Request("https://test.invalid", { method: "POST", body: JSON.stringify(candidate("whatsapp", internal.quoteSignature)) }), {
    client: null, recipient: "2348000000000", rateLimit: noLimit, logger: { error() {} },
    createOrder: (body, client, options) => createWhatsappOrder(body, client, { ...options, createOrder }),
  });
  const whatsappText = await whatsappResponse.text();
  assert.equal(whatsappResponse.status, 201, whatsappText);
  const whatsapp = JSON.parse(whatsappText).order;
  assert.match(whatsapp.whatsapp.message, /Meal swaps for your allergies/);
  assert.match(whatsapp.whatsapp.message, /Meal plan discount/);
  assert.doesNotMatch(whatsappText, PUBLIC_LEAK);
  assert.doesNotMatch(decodeURIComponent(whatsapp.whatsapp.url), PUBLIC_LEAK);

  const paystackResponse = await handleInitializePaystackRequest(new Request("https://test.invalid", { method: "POST", body: JSON.stringify(candidate("paystack", internal.quoteSignature)) }), {
    client: null, secretKey: "fixture-only", storefrontUrl: "https://shop.example.test/", rateLimit: noLimit, logger: { error() {} },
    createCheckout: (body, client, options) => createPaystackCheckout(body, client, {
      ...options, createOrder,
      createReference: () => "NUE-PAY-C12",
      persistAttempt: async () => ({ order_id: "7c000000-0000-4000-8000-000000000002", order_reference: "NUE-012002", created_at: NOW.toISOString(), payment_status: "pending", fulfilment_status: "pending", payment_id: "7c000000-0000-4000-8000-000000000003", provider_reference: "NUE-PAY-C12" }),
      initializeTransaction: async ({ amountKobo, amount }) => {
        // The provider is asked for exactly the discounted plan plus delivery.
        assert.equal(amountKobo ?? amount, internal.pricing.subtotalKobo + 150_000);
        return { authorization_url: "https://checkout.paystack.com/NUE-PAY-C12" };
      },
    }),
  });
  const paystackText = await paystackResponse.text();
  assert.equal(paystackResponse.status, 201, paystackText);
  assert.doesNotMatch(paystackText, PUBLIC_LEAK);
});

// ---------------------------------------------------------------------------
// 12.2 quote-meal-plan request hardening (confirmation)
// ---------------------------------------------------------------------------

test("quote-meal-plan: rate limit first, 8 KiB body cap, strict schema, and no request body in logs", async () => {
  let quoted = 0;
  const createQuotes = async () => { quoted += 1; return { quotes: [] }; };
  const post = (body) => new Request("https://test.invalid", { method: "POST", body });

  const limited = await handleQuoteMealPlanRequest(post("{}"), { client: null, rateLimit: async () => false, createQuotes, logger: { error() {} } });
  assert.equal(limited.status, 429);
  assert.equal(quoted, 0, "rate limiting happens before any work");

  const oversized = await handleQuoteMealPlanRequest(post(JSON.stringify({ mealPlanIds: [IDs.plan], allergies: [], pad: "x".repeat(9 * 1024) })), { client: null, rateLimit: async () => true, createQuotes, logger: { error() {} } });
  assert.equal(oversized.status, 413);
  assert.equal(quoted, 0);

  for (const body of [
    { mealPlanIds: [IDs.plan], allergies: [], costs: true },
    { mealPlanIds: [IDs.plan], allergies: ["dairy"], minMarginBps: 0 },
    { mealPlanIds: Array.from({ length: 11 }, (_, i) => `6c000000-0000-4000-8000-${String(i).padStart(12, "0")}`), allergies: [] },
    { mealPlanIds: [IDs.plan], allergies: ["chocolate"] },
  ]) {
    const response = await handleQuoteMealPlanRequest(post(JSON.stringify(body)), { client: null, rateLimit: async () => true, logger: { error() {} } });
    assert.equal(response.status, 400, JSON.stringify(body));
  }

  const logged = [];
  const failing = await handleQuoteMealPlanRequest(post(JSON.stringify({ mealPlanIds: [IDs.plan], allergies: ["dairy", "sesame"] })), {
    client: null, rateLimit: async () => true,
    createQuotes: async () => { throw new Error("database exploded with dairy sesame"); },
    logger: { error: (...args) => logged.push(args) },
  });
  assert.equal(failing.status, 500);
  assert.doesNotMatch(JSON.stringify(logged), /dairy|sesame|mealPlanIds|exploded/);
  assert.doesNotMatch(await failing.text(), /dairy|sesame|exploded/);

  const source = await read("supabase/functions/quote-meal-plan/handler.js");
  assert.doesNotMatch(source, /console\.(log|info|debug)|logger\.(log|info|debug)/, "no informational logging in the quote handler");
  assert.match(source, /MAX_BODY_BYTES = 8 \* 1024/);
});

// ---------------------------------------------------------------------------
// 12.2 Storefront cost boundary scan
// ---------------------------------------------------------------------------

test("cost boundary scan finds every server-only name and treats a missing build as a failure", async (t) => {
  assert.deepEqual(SERVER_ONLY_COST_TOKENS, ["meal_costs", "cost_kobo", "min_margin_bps", "meal_plan_pricing_flags"]);
  assert.deepEqual(findCostTokens("select cost_kobo from meal_costs").map((hit) => hit.token).sort(), ["cost_kobo", "meal_costs"]);
  assert.deepEqual(findCostTokens("costTotalKobo minMarginBps priceKobo"), [], "camelCase public names are not the database names");

  const directory = await mkdtemp(path.join(os.tmpdir(), "nuede-c12-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "assets"));
  await writeFile(path.join(directory, "assets", "index.js"), "const ok = 1;");
  assert.deepEqual((await scanForCostTokens([directory])).violations, []);
  await writeFile(path.join(directory, "assets", "leak.js"), 'fetch("/rest/v1/meal_costs?select=cost_kobo")');
  const leak = await scanForCostTokens([directory]);
  assert.equal(leak.violations.length, 2);
  await assert.rejects(scanForCostTokens([path.join(directory, "missing-dist")]), { code: "ENOENT" });
});

test("storefront source contains no cost or margin names, and the scan is wired into test:secrets and the build", async () => {
  const [sourceDirectory] = storefrontCostBoundaryDirectories(repositoryRoot, { build: false });
  const result = await scanForCostTokens([sourceDirectory]);
  assert.ok(result.files > 50, "the scan really read the storefront source");
  assert.deepEqual(result.violations, []);
  assert.match(await read("scripts/verify-cycle18-secrets.mjs"), /scanForCostTokens\(storefrontCostBoundaryDirectories\(process\.cwd\(\)\)\)/);
  assert.match(await read("scripts/build-storefront.mjs"), /await assertStorefrontCostBoundary\(repositoryRoot\)/);
  const pkg = JSON.parse(await read("package.json"));
  assert.equal(pkg.scripts["test:browser:meal-plans-v2"], "node scripts/verify-meal-plans-v2-browser.mjs");
});
