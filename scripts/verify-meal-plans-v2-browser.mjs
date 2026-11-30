// Meal Plan v2, Cycle 12 (12.1): end-to-end mocked browser journey.
//
// The REAL admin and storefront apps run in Vite against mocked Supabase HTTP,
// following the Cycle 18 fixture approach. Every commerce endpoint is answered
// by the REAL server code on the current fixture rows:
//   quote-meal-plan        → quoteMealPlans (loader context → engines → toPublicQuote)
//   create-whatsapp-order  → createWhatsappOrder → createAuthoritativeOrder
//   initialize-paystack    → createPaystackCheckout → createAuthoritativeOrder
// so admin edits (pricing rules, slot tags, cost prices, meal prices) change
// what the server quotes and charges, exactly as they would in production.
// Only persistence, Paystack and WhatsApp are fakes. No hosted data is read or
// changed. This is NOT database, RLS or hosted-provider proof.
//
// Journey:
//   1. Admin sets a 10% discount and 20% margin, tags a meal's swap slot and
//      enters its cost price.
//   2. Customer picks a plan, selects dairy, sees swaps and the discounted
//      price, and orders via WhatsApp; the message has the swaps and price lines.
//   3. Same via Paystack; the amount initialised = discounted plan + delivery.
//   4. An unresolvable allergy combination cannot check out (UI and server)
//      and shows the dietitian's contact.
//   5. Admin changes a meal price mid-journey → 409 → customer reconfirms.
//   6. Admin opens the order and sees the swaps and the price block.
/* global document, window */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

import { checkoutSubmissionSchema } from "../packages/validation/src/checkout.js";
import { createAuthoritativeOrder } from "../supabase/functions/_shared/order/engine.js";
import { OrderError, publicErrorBody } from "../supabase/functions/_shared/order/errors.js";
import { resolveFixedMealPlan } from "../supabase/functions/_shared/order/mealPlan.js";
import { buildMealPlanQuoteContext, quoteMealPlan } from "../supabase/functions/_shared/order/mealPlanQuote.js";
import { createWhatsappOrder } from "../supabase/functions/create-whatsapp-order/handler.js";
import { createPaystackCheckout } from "../supabase/functions/initialize-paystack/handler.js";
import { quoteMealPlans } from "../supabase/functions/quote-meal-plan/handler.js";
import { token, user } from "./cycle18-browser-fixtures.mjs";

process.env.VITE_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY = "meal-plans-v2-public-fixture";
const output = path.resolve("coverage/meal-plans-v2");
await mkdir(output, { recursive: true });

const STOREFRONT_PORT = 5391;
const ADMIN_PORT = 5392;
const uuid = (prefix, number) => `${prefix}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const now = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Fixture state (mutated by the admin through the mocked HTTP API)
// ---------------------------------------------------------------------------

const category = { id: uuid("a0", 1), name: "Mains", slug: "mains", is_enabled: true, sort_order: 0 };
const P = { oats: uuid("a1", 1), yam: uuid("a1", 2), creamy: uuid("a1", 3), salad: uuid("a1", 4), wrap: uuid("a1", 5), bowl: uuid("a1", 6) };
const V = { rice: uuid("a2", 1), beans: uuid("a2", 2) };
const PLAN = uuid("a3", 1);
const ZONE = { id: uuid("a4", 1), name: "Wuse", fee_kobo: 150_000, is_active: true, sort_order: 0 };

function productRow(id, name, overrides = {}) {
  return {
    id, category_id: category.id, category, product_type: "standard", name, slug: name.toLowerCase().replaceAll(" ", "-"), description: `${name} fixture.`,
    price_kobo: 500_000, calories: 600, protein_g: "30.00", carbohydrates_g: "40.00", fat_g: "10.00", image_path: null, status: "available",
    requires_variant_selection: false, default_variant_id: null, is_featured: false, sort_order: 0, updated_at: "2026-11-30T08:00:00Z",
    allergens: [], allergens_confirmed: true, meal_slots: [], product_variants: [], product_addon_assignments: [], ...overrides,
  };
}
function variantRow(id, productId, name, price, allergens, sort) {
  return { id, product_id: productId, name, description: "", price_kobo: price, calories: 650, protein_g: "30.00", carbohydrates_g: "40.00", fat_g: "10.00", image_path: null, status: "available", sort_order: sort, updated_at: "2026-11-30T08:00:00Z", allergens, allergens_confirmed: true };
}
const products = [
  productRow(P.oats, "Oat Bowl", { price_kobo: 600_000, calories: 400, allergens: ["dairy"], meal_slots: ["breakfast"], sort_order: 0 }),
  productRow(P.yam, "Yam Porridge", { price_kobo: 550_000, calories: 420, meal_slots: ["breakfast"], sort_order: 1 }),
  productRow(P.creamy, "Creamy Chicken", { price_kobo: 1_200_000, calories: 700, allergens: ["dairy"], meal_slots: ["lunch"], sort_order: 2 }),
  // Not yet tagged and not yet costed: step 1 is the admin doing both.
  productRow(P.salad, "Chicken Salad Bowl", { price_kobo: 1_100_000, calories: 650, allergens: ["sesame"], meal_slots: [], sort_order: 3 }),
  productRow(P.wrap, "Fish Wrap", { price_kobo: 1_050_000, calories: 560, allergens: ["fish", "gluten"], meal_slots: ["lunch"], sort_order: 4 }),
  productRow(P.bowl, "Build a Bowl", {
    product_type: "grouped", price_kobo: null, calories: null, requires_variant_selection: true, default_variant_id: V.rice, meal_slots: ["lunch"], sort_order: 5,
    product_variants: [variantRow(V.rice, P.bowl, "Rice", 900_000, ["egg"], 0), variantRow(V.beans, P.bowl, "Beans", 850_000, ["soy"], 1)],
  }),
];
let costs = [
  { id: uuid("a5", 1), product_id: P.oats, variant_id: null, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("a5", 2), product_id: P.yam, variant_id: null, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("a5", 3), product_id: P.creamy, variant_id: null, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("a5", 4), product_id: P.wrap, variant_id: null, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("a5", 5), product_id: null, variant_id: V.rice, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("a5", 6), product_id: null, variant_id: V.beans, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
];
// Rules start off; step 1 turns them on.
const pricingSettings = { id: true, discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null, updated_at: "2026-11-30T08:00:00Z", updated_by: null };
const planItems = [
  { day_number: 1, meal_slot: "breakfast", product_id: P.oats, variant_id: null },
  { day_number: 1, meal_slot: "lunch", product_id: P.creamy, variant_id: null },
  { day_number: 2, meal_slot: "breakfast", product_id: P.yam, variant_id: null },
  { day_number: 2, meal_slot: "lunch", product_id: P.bowl, variant_id: V.rice },
];
const plan = { id: PLAN, slug: "nuede-lean", name: "Nuede Lean", tagline: "Lighter days, steady energy.", description: "A two-day fixture plan.", image_path: null, price_kobo: null, duration_days: 2, included_slots: ["breakfast", "lunch"], goal_keys: ["lose_weight"], status: "available", sort_order: 1, updated_at: "2026-11-30T08:00:00Z" };

const byId = (id) => products.find((product) => product.id === id);
function planRow() {
  return {
    ...plan,
    meal_plan_items: planItems.map((item, index) => {
      const product = byId(item.product_id);
      return { id: uuid("a6", index + 1), ...item, product, variant: item.variant_id ? product.product_variants.find((variant) => variant.id === item.variant_id) : null };
    }),
  };
}

/** The rows the server quote loader would read right now (service role). */
function quoteRows() {
  return {
    plans: [{ id: plan.id, name: plan.name, status: plan.status, duration_days: plan.duration_days, included_slots: plan.included_slots }],
    items: planItems.map((item) => ({ meal_plan_id: plan.id, ...item })),
    products: products.map((row) => ({ id: row.id, name: row.name, product_type: row.product_type, status: row.status, price_kobo: row.price_kobo, calories: row.calories, sort_order: row.sort_order, default_variant_id: row.default_variant_id, allergens: row.allergens, allergens_confirmed: row.allergens_confirmed, meal_slots: row.meal_slots, category: { is_enabled: category.is_enabled } })),
    variants: products.flatMap((row) => row.product_variants.map((variant) => ({ id: variant.id, product_id: row.id, name: variant.name, status: variant.status, price_kobo: variant.price_kobo, calories: variant.calories, sort_order: variant.sort_order, allergens: variant.allergens, allergens_confirmed: variant.allergens_confirmed }))),
    costs: costs.map(({ product_id, variant_id, cost_kobo }) => ({ product_id, variant_id, cost_kobo })),
    settings: { discount_bps: pricingSettings.discount_bps, min_margin_bps: pricingSettings.min_margin_bps, min_price_per_meal_kobo: pricingSettings.min_price_per_meal_kobo },
  };
}
const quoteContext = () => buildMealPlanQuoteContext(quoteRows());
const internalQuote = (allergies) => { const context = quoteContext(); return quoteMealPlan(context, context.plans.get(PLAN), allergies); };

/** The order engine's catalog context (loadOrderContext shape) from current rows. */
function orderContext() {
  return {
    products: products.map((row) => ({ id: row.id, name: row.name, product_type: row.product_type, price_kobo: row.price_kobo, calories: row.calories, protein_g: null, carbohydrates_g: null, fat_g: null, status: row.status, requires_variant_selection: row.requires_variant_selection && !row.default_variant_id, default_variant_id: row.default_variant_id })),
    variants: products.flatMap((row) => row.product_variants.map((variant) => ({ id: variant.id, product_id: row.id, name: variant.name, price_kobo: variant.price_kobo, calories: variant.calories, protein_g: null, carbohydrates_g: null, fat_g: null, status: variant.status }))),
    addons: [], assignments: [],
    deliveryZone: ZONE,
    checkoutSettings: { paystack_enabled: true, whatsapp_enabled: true },
  };
}

const orders = [];
const whatsappMessages = [];
const paystackInitialisations = [];
const orderPayloads = [];
const adminWrites = [];
function persist(snapshot, overrides = {}) {
  const index = orders.length;
  const order = {
    ...structuredClone(snapshot.order), id: uuid("a7", index + 1), order_reference: `NUE-V2-${String(index + 1).padStart(4, "0")}`,
    payment_status: "unpaid", fulfilment_status: "pending", created_at: now(), updated_at: now(), payments: [],
    order_items: snapshot.items.map((item, i) => ({ ...structuredClone(item), id: uuid("a8", index * 20 + i + 1), created_at: now(), order_item_addons: [] })),
    ...overrides,
  };
  orders.push(order);
  return { order_id: order.id, order_reference: order.order_reference, created_at: order.created_at, payment_status: order.payment_status, fulfilment_status: order.fulfilment_status };
}
/** The real authoritative engine on the current rows. */
const engine = (candidate, client, overrides = {}) => createAuthoritativeOrder(candidate, client, {
  loadMealPlan: async (_client, request) => resolveFixedMealPlan(request, quoteContext()),
  loadContext: async () => orderContext(),
  persist: async (_client, snapshot) => persist(snapshot),
  ...overrides,
});

// ---------------------------------------------------------------------------
// Mocked Supabase HTTP
// ---------------------------------------------------------------------------

const errors = [];
const unexpected = [];
const storefrontBodies = [];
const axeViolations = [];
const checks = [];

/** Filters rows by simple `col=eq.value` query parameters. */
function filtered(rows, url) {
  let result = rows;
  for (const [key, value] of url.searchParams) {
    if (!value.startsWith("eq.") || ["select", "order", "limit"].includes(key)) continue;
    const expected = value.slice(3);
    result = result.filter((row) => String(row[key]) === expected);
  }
  return result;
}

async function mock(route) {
  const request = route.request();
  const url = new URL(request.url());
  const name = url.pathname.split("/").at(-1);
  const method = request.method();
  const fromStorefront = (request.headers().origin ?? request.headers().referer ?? "").includes(`:${STOREFRONT_PORT}`);
  const wantsObject = /vnd\.pgrst\.object/.test(request.headers().accept ?? "");
  const respond = (data, status = 200) => {
    const body = JSON.stringify(data);
    if (fromStorefront) storefrontBodies.push({ path: url.pathname, body });
    return route.fulfill({ status, contentType: "application/json", body, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-range": "0-0/0" } });
  };
  const rows = (list) => respond(wantsObject ? (list[0] ?? null) : list);
  if (method === "OPTIONS") return respond({});

  // Auth (admin)
  if (name === "token") return respond({ access_token: token, refresh_token: "qa-refresh", token_type: "bearer", expires_in: 3600, user });
  if (name === "user") return respond(user);
  if (name === "logout") return respond({});
  if (name === "admin_users") return respond({ ...user, display_name: "QA owner", role: "owner", is_active: true });

  // Catalog
  if (name === "categories") return rows([category]);
  if (name === "product_addons" || name === "product_slug_redirects" || name === "feedback" || name === "published_testimonials" || name === "testimonials") return rows([]);
  if (name === "replace_product_addon_assignments") { adminWrites.push({ name, body: request.postDataJSON() }); return respond(null); }
  if (name === "products") {
    if (method === "PATCH") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      const target = byId(id);
      const body = request.postDataJSON();
      adminWrites.push({ name, method, id, body });
      for (const key of ["name", "description", "price_kobo", "calories", "status", "meal_slots", "allergens", "allergens_confirmed", "slug"]) if (key in body) target[key] = body[key];
      target.updated_at = now();
      return rows([target]);
    }
    if (method !== "GET") throw new Error(`Unexpected products ${method}`);
    return rows(filtered(products, url));
  }
  if (name === "product_variants") return rows(filtered(products.flatMap((row) => row.product_variants), url));
  if (name === "meal_costs") {
    if (fromStorefront) throw new Error("The storefront requested meal_costs");
    if (method === "POST") {
      const body = request.postDataJSON();
      adminWrites.push({ name, method, body });
      const created = { id: uuid("a5", 100 + costs.length), variant_id: null, product_id: null, ...(Array.isArray(body) ? body[0] : body), updated_at: now() };
      costs.push(created);
      return rows([created]);
    }
    if (method === "PATCH") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      const body = request.postDataJSON();
      adminWrites.push({ name, method, id, body });
      const target = costs.find((cost) => cost.id === id);
      Object.assign(target, body, { updated_at: now() });
      return rows([target]);
    }
    if (method === "DELETE") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      adminWrites.push({ name, method, id });
      costs = costs.filter((cost) => cost.id !== id);
      return rows([]);
    }
    return rows(filtered(costs, url));
  }
  if (name === "meal_plan_pricing_settings") {
    if (fromStorefront) throw new Error("The storefront requested meal_plan_pricing_settings");
    if (method === "PATCH") {
      const body = request.postDataJSON();
      adminWrites.push({ name, method, body });
      Object.assign(pricingSettings, body, { updated_at: now() });
    }
    return rows([pricingSettings]);
  }
  if (name === "meal_plans") return rows(filtered([planRow()], url));

  // Checkout configuration
  if (name === "delivery_zones") return rows([ZONE]);
  if (name === "checkout_payment_options" || name === "checkout_settings") return rows([{ id: true, paystack_enabled: true, whatsapp_enabled: true, updated_at: "2026-11-30T08:00:00Z" }]);

  // Edge Functions, answered by the real server code
  if (name === "quote-meal-plan") {
    try { return respond(await quoteMealPlans(request.postDataJSON(), null, { loadContext: async () => quoteContext() })); }
    catch (error) { return respond(publicErrorBody(error), error instanceof OrderError ? error.status : 500); }
  }
  if (name === "create-whatsapp-order" || name === "initialize-paystack") {
    const candidate = request.postDataJSON();
    orderPayloads.push(checkoutSubmissionSchema.parse(candidate));
    try {
      if (name === "create-whatsapp-order") {
        const order = await createWhatsappOrder(candidate, null, { recipient: "2348000000000", createOrder: engine });
        whatsappMessages.push(order.whatsapp.message);
        return respond({ order }, 201);
      }
      const reference = `NUE-V2-PAY-${orders.length + 1}`;
      const payment = await createPaystackCheckout(candidate, null, {
        storefrontUrl: `http://127.0.0.1:${STOREFRONT_PORT}/`, secretKey: "fixture-only", createOrder: engine, createReference: () => reference,
        persistAttempt: async (_client, snapshot) => {
          const saved = persist(snapshot, { payment_method: "paystack", payment_status: "pending" });
          const order = orders.at(-1);
          order.payments.push({ id: uuid("a9", orders.length), status: "pending", verification_status: "unverified", provider_reference: reference, amount_kobo: order.total_kobo, provider: "paystack", payment_method: "paystack", created_at: order.created_at });
          return { ...saved, payment_status: "pending", payment_id: order.payments[0].id, provider_reference: reference };
        },
        initializeTransaction: async (input) => { paystackInitialisations.push(input); return { authorization_url: `https://checkout.paystack.com/${reference}` }; },
      });
      return respond({ payment }, 201);
    } catch (error) {
      return respond(publicErrorBody(error), error instanceof OrderError ? error.status : 500);
    }
  }

  // Admin orders
  if (name === "orders") return rows(filtered(orders, url));
  if (name === "list_admin_orders") return respond(orders.map((order) => ({ ...order, has_allergies: (order.customer_allergies?.length ?? 0) > 0, total_count: orders.length, item_count: order.order_items.length })));

  unexpected.push(`${method} ${url.pathname}`);
  return respond({ message: "unexpected fixture request" }, 500);
}

async function noHorizontalScroll(page, label) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label}: no horizontal scroll`);
}
async function axe(page, label, include = ["main"]) {
  const builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]);
  for (const selector of include) builder.include(selector);
  for (const violation of (await builder.analyze()).violations) axeViolations.push({ label, id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) });
}
async function step(label, run) {
  await run();
  checks.push(label);
  console.log(`PASS ${label}`);
}
async function fillCustomer(page, method) {
  await page.getByLabel("Full name").fill("Ada Obi");
  await page.getByLabel("Phone number").fill("08030000000");
  await page.getByLabel("Email", { exact: true }).fill("ada@example.com");
  await page.getByLabel("Street address").fill("12 Example Street, Abuja");
  await page.getByLabel("Delivery area").selectOption(ZONE.id);
  await page.getByRole("radio", { name: method === "paystack" ? /Pay with Paystack/ : /Continue on WhatsApp/ }).check();
}
async function openPlanWithAllergies(page, base, allergyLabels) {
  await page.goto(`${base}/meal-plans/nuede-lean`);
  const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Order this plan" }) });
  await expect(panel.getByRole("button", { name: /Continue to checkout/ })).toBeVisible();
  for (const label of allergyLabels) await page.getByLabel(label, { exact: true }).check();
  return panel;
}

const servers = [];
let browser;
try {
  for (const [app, port] of [["storefront", STOREFRONT_PORT], ["admin", ADMIN_PORT]]) {
    const server = await createServer({ root: path.resolve(`apps/${app}`), server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
    await server.listen();
    servers.push(server);
  }
  const storefront = `http://127.0.0.1:${STOREFRONT_PORT}`;
  const admin = `http://127.0.0.1:${ADMIN_PORT}`;
  browser = await chromium.launch({ headless: true, channel: process.env.NUEDE_BROWSER_CHANNEL || "msedge" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(15_000);
  await context.route("http://127.0.0.1:54321/**", async (route) => {
    try { await mock(route); } catch (error) { errors.push(error.message); await route.fulfill({ status: 500, contentType: "application/json", body: "{}" }); }
  });
  await context.routeWebSocket("**/realtime/**", (socket) => socket.close());
  await context.route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Mock WhatsApp handoff</h1>" }));
  await context.route("https://checkout.paystack.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Mock hosted Paystack</h1>" }));
  const adminPage = await context.newPage();
  adminPage.on("pageerror", (error) => errors.push(`admin: ${error.message}`));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`storefront: ${error.message}`));

  // -------------------------------------------------------------------------
  await step("1. admin sets a 10% discount and 20% margin, tags a swap slot and enters a cost price", async () => {
    await adminPage.goto(`${admin}/settings`);
    await adminPage.getByLabel("Email address", { exact: false }).fill(user.email);
    await adminPage.getByLabel("Password", { exact: false }).fill("QA-browser-only-123!");
    await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await adminPage.getByRole("heading", { name: "Meal plan pricing" }).waitFor();
    await adminPage.getByLabel("Meal plan discount (%)").fill("10");
    await adminPage.getByLabel("Minimum profit margin (%)").fill("20");
    await adminPage.getByLabel("Minimum price per meal (NGN)").fill("");
    await adminPage.getByRole("button", { name: "Save meal plan pricing" }).click();
    await expect.poll(() => adminWrites.filter((write) => write.name === "meal_plan_pricing_settings").length).toBe(1);
    assert.deepEqual(adminWrites.find((write) => write.name === "meal_plan_pricing_settings").body, { discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: null });

    // Before the salad is tagged and costed, a dairy customer can't get the discount.
    const before = internalQuote(["dairy"]);
    assert.notEqual(before.substitution.items.find((item) => item.dayNumber === 1 && item.mealSlot === "lunch").productId, P.salad, "untagged salad is never a swap");

    await adminPage.goto(`${admin}/menu`);
    await adminPage.getByRole("heading", { name: "Menu", exact: true }).waitFor();
    await adminPage.getByRole("row").filter({ hasText: "Chicken Salad Bowl" }).getByRole("button", { name: "Edit" }).click();
    const editor = adminPage.getByRole("dialog", { name: "Edit standard meal" });
    await editor.getByRole("checkbox", { name: "Lunch", exact: true }).check();
    const costField = editor.getByLabel("Cost price (NGN)");
    await expect(costField).toBeEnabled();
    await costField.fill("3000");
    await expect(editor).toContainText("Margin at full price");
    await editor.getByRole("button", { name: "Save changes" }).click();
    await editor.waitFor({ state: "detached" });
    const productWrite = adminWrites.find((write) => write.name === "products" && write.id === P.salad);
    assert.deepEqual(productWrite.body.meal_slots, ["lunch"]);
    assert.ok(!Object.keys(productWrite.body).some((key) => /cost/.test(key)), "cost never saved on the product");
    await expect.poll(() => adminWrites.filter((write) => write.name === "meal_costs").length).toBe(1);
    assert.deepEqual(adminWrites.find((write) => write.name === "meal_costs").body, { product_id: P.salad, variant_id: null, cost_kobo: 300_000 });
    assert.deepEqual(byId(P.salad).meal_slots, ["lunch"]);
    await adminPage.screenshot({ path: path.join(output, "admin-menu-after-tagging.png"), fullPage: true });
  });

  // -------------------------------------------------------------------------
  let whatsappOrder;
  await step("2. customer selects dairy, sees swaps and the discounted price, and orders via WhatsApp", async () => {
    await page.goto(`${storefront}/meal-plans`);
    await page.getByRole("link", { name: "Skip and see all plans" }).click();
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: "Nuede Lean" }) });
    await expect(card).toContainText("₦29,250");
    await expect(card.locator("s")).toContainText("₦32,500");

    const panel = await openPlanWithAllergies(page, storefront, ["Dairy"]);
    const menu = page.locator("section").filter({ has: page.getByRole("heading", { name: "Day-by-day menu" }) });
    await expect(menu.getByText("Swapped", { exact: true })).toHaveCount(2);
    await expect(menu).toContainText("Replaces Creamy Chicken · contains dairy");
    await expect(menu).toContainText("Replaces Oat Bowl · contains dairy");
    await expect(menu).toContainText("Chicken Salad Bowl");
    await expect(panel).toContainText("Meal plan discount (10%)");
    await expect(panel).toContainText("₦27,900");
    await page.screenshot({ path: path.join(output, "storefront-dairy-swaps.png"), fullPage: true });
    await axe(page, "plan detail with swaps");
    await panel.getByRole("button", { name: /Continue to checkout/ }).click();
    await page.waitForURL(`${storefront}/checkout?source=meal-plan`);
    await fillCustomer(page, "whatsapp");
    const summary = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your meal plan", level: 2 }) }).last();
    await expect(summary).toContainText("₦1,500 × 2 days");
    await expect(summary).toContainText("₦30,900");
    await page.getByRole("button", { name: "Continue on WhatsApp", exact: true }).click();
    await page.getByText(/NUE-V2-\d{4}/).first().waitFor();

    whatsappOrder = orders.at(-1);
    assert.equal(whatsappOrder.order_type, "meal_plan");
    assert.equal(whatsappOrder.subtotal_kobo, 2_790_000);
    assert.equal(whatsappOrder.total_kobo, 2_790_000 + 150_000 * 2);
    assert.equal(whatsappOrder.meal_plan_meals_total_kobo, 3_100_000);
    assert.equal(whatsappOrder.meal_plan_discount_kobo, 310_000);
    assert.equal(whatsappOrder.meal_plan_discount_bps_applied, 1000);
    assert.equal(whatsappOrder.meal_plan_substitution_count, 2);
    const message = whatsappMessages.at(-1);
    assert.match(message, /Meal swaps for your allergies/);
    assert.match(message, /Chicken Salad Bowl \(swapped from Creamy Chicken – dairy\)/);
    assert.match(message, /Yam Porridge \(swapped from Oat Bowl – dairy\)/);
    assert.match(message, /Meals total/);
    assert.match(message, /Meal plan discount \(10%\)/);
    assert.match(message, /Plan price/);
    assert.match(message, /Delivery fee/);
    assert.doesNotMatch(message, /cost|margin|flag/i);
    await writeFile(path.join(output, "whatsapp-message.txt"), message);
  });

  // -------------------------------------------------------------------------
  await step("3. Paystack: the amount initialised equals the discounted plan price plus delivery", async () => {
    const panel = await openPlanWithAllergies(page, storefront, ["Dairy"]);
    await expect(panel).toContainText("₦27,900");
    await panel.getByRole("button", { name: /Continue to checkout/ }).click();
    await page.waitForURL(`${storefront}/checkout?source=meal-plan`);
    await fillCustomer(page, "paystack");
    await page.getByRole("button", { name: "Pay with Paystack", exact: true }).click();
    await page.waitForURL("https://checkout.paystack.com/**");
    const init = paystackInitialisations.at(-1);
    assert.equal(init.amountKobo, 2_790_000 + 150_000 * 2, "Paystack amount = discounted plan + delivery × days");
    const order = orders.at(-1);
    assert.equal(order.total_kobo, init.amountKobo);
    assert.equal(order.payments[0].amount_kobo, init.amountKobo);
    assert.equal(order.meal_plan_substitution_count, 2);
  });

  // -------------------------------------------------------------------------
  await step("4. an unresolvable allergy combination cannot check out and shows the dietitian", async () => {
    const panel = await openPlanWithAllergies(page, storefront, ["Dairy", "Sesame", "Fish", "Eggs", "Soy"]);
    const alert = panel.getByRole("alert");
    await expect(alert).toContainText("We can't make Day 1 lunch");
    await expect(alert).toContainText("+234 907 601 0745");
    await expect(panel.locator('a[href="tel:+2349076010745"]').first()).toBeVisible();
    await expect(panel.getByRole("button", { name: /Continue to checkout/ })).toBeDisabled();
    await page.screenshot({ path: path.join(output, "storefront-unresolvable.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 900 });
    await noHorizontalScroll(page, "unresolvable plan 390");
    await page.setViewportSize({ width: 1440, height: 1000 });
    // A crafted request that skips the UI is refused by the server too.
    const allergies = ["dairy", "egg", "fish", "sesame", "soy"];
    const before = orders.length;
    await assert.rejects(createWhatsappOrder({
      orderType: "meal_plan", paymentMethod: "whatsapp", deliveryZoneId: ZONE.id, mealPlanId: PLAN, startDate: orderPayloads.at(-1).startDate,
      customer: { fullName: "Ada Obi", phone: "08030000000", email: "", address: "12 Example Street, Abuja", landmark: "" },
      preferences: { goal: null, allergies, otherAllergies: "", allergyAcknowledged: true },
      quoteSignature: internalQuote(allergies).quoteSignature,
    }, null, { recipient: "2348000000000", createOrder: engine }), (error) => error.code === "MEAL_PLAN_NO_SAFE_ALTERNATIVE" && error.status === 422 && /\+234 907 601 0745/.test(error.message));
    assert.equal(orders.length, before, "nothing persisted");
    for (const label of ["Dairy", "Sesame", "Fish", "Eggs", "Soy"]) await page.getByLabel(label, { exact: true }).uncheck();
  });

  // -------------------------------------------------------------------------
  let reconfirmedOrder;
  await step("5. admin changes a meal price mid-journey → 409 → the customer reconfirms and orders", async () => {
    const panel = await openPlanWithAllergies(page, storefront, ["Dairy"]);
    await expect(panel).toContainText("₦27,900");
    await panel.getByRole("button", { name: /Continue to checkout/ }).click();
    await page.waitForURL(`${storefront}/checkout?source=meal-plan`);
    await fillCustomer(page, "whatsapp");
    const summary = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your meal plan", level: 2 }) }).last();
    await expect(summary).toContainText("₦30,900");

    // The admin raises the salad's price while the customer is on checkout.
    await adminPage.goto(`${admin}/menu`);
    await adminPage.getByRole("row").filter({ hasText: "Chicken Salad Bowl" }).getByRole("button", { name: "Edit" }).click();
    const editor = adminPage.getByRole("dialog", { name: "Edit standard meal" });
    await editor.getByLabel("Price (NGN)", { exact: true }).fill("13000");
    await editor.getByRole("button", { name: "Save changes" }).click();
    await editor.waitFor({ state: "detached" });
    assert.equal(byId(P.salad).price_kobo, 1_300_000);

    const before = orders.length;
    await page.getByRole("button", { name: "Continue on WhatsApp", exact: true }).click();
    const changed = page.locator("#checkout-meal-plan-quote-changed");
    await expect(changed).toContainText("Your plan's meals or price changed");
    await expect(changed).toContainText("The plan price is now ₦29,700 (it was ₦27,900)");
    await expect(page.getByRole("button", { name: "Continue on WhatsApp", exact: true })).toBeDisabled();
    assert.equal(orders.length, before, "the stale order was not persisted");
    await page.screenshot({ path: path.join(output, "storefront-quote-changed.png"), fullPage: true });
    await changed.getByRole("button", { name: "Confirm the updated plan" }).click();
    await expect(changed).toHaveCount(0);
    await expect(summary).toContainText("₦29,700");
    await page.getByRole("button", { name: "Continue on WhatsApp", exact: true }).click();
    await page.getByText(/NUE-V2-\d{4}/).first().waitFor();
    reconfirmedOrder = orders.at(-1);
    assert.equal(orders.length, before + 1);
    assert.equal(reconfirmedOrder.subtotal_kobo, 2_970_000);
    assert.equal(orderPayloads.at(-1).quoteSignature, internalQuote(["dairy"]).quoteSignature, "resubmitted with the fresh signature");
  });

  // -------------------------------------------------------------------------
  await step("6. admin opens the order and sees the swaps and the meal plan price block", async () => {
    await adminPage.goto(`${admin}/orders/${whatsappOrder.order_reference}`);
    await adminPage.getByRole("heading", { name: whatsappOrder.order_reference, exact: true }).waitFor();
    await expect(adminPage.getByText("2 meals were swapped for the customer's allergies.", { exact: false })).toBeVisible();
    await expect(adminPage.getByText("Swapped from Creamy Chicken · Dairy").first()).toBeVisible();
    await expect(adminPage.getByText("Swapped from Oat Bowl · Dairy").first()).toBeVisible();
    const price = adminPage.locator("section").filter({ has: adminPage.getByRole("heading", { name: "Meal plan price" }) });
    await expect(price).toContainText("₦31,000");
    await expect(price).toContainText("−₦3,100 (10%)");
    await expect(price).toContainText("₦27,900");
    await expect(price).toContainText("₦30,900");
    await expect(price).toContainText("Internal: never shown to customers");
    await adminPage.screenshot({ path: path.join(output, "admin-order-detail.png"), fullPage: true });
    await axe(adminPage, "admin order detail");
    await adminPage.setViewportSize({ width: 390, height: 900 });
    await noHorizontalScroll(adminPage, "admin order detail 390");
    await adminPage.setViewportSize({ width: 1440, height: 1000 });
  });

  // -------------------------------------------------------------------------
  await step("no storefront response or browser storage carried cost, margin or flag data", async () => {
    assert.ok(storefrontBodies.length > 10, "storefront responses were captured");
    const leak = /meal_costs|cost_kobo|min_margin_bps|meal_plan_pricing_flags|costTotalKobo|marginChecked|minMarginBps|discount_capped_by_margin|below_margin_at_full_price|cost_missing/;
    const leaked = storefrontBodies.filter(({ body }) => leak.test(body)).map(({ path: requestPath }) => requestPath);
    assert.deepEqual(leaked, []);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.localStorage)), /cost|margin|flag/i);
  });

  assert.deepEqual(unexpected, [], "no unexpected fixture requests");
  assert.deepEqual(errors, [], `page or fixture errors: ${errors.join("; ")}`);
  const serious = axeViolations.filter(({ impact }) => impact === "serious" || impact === "critical");
  await writeFile(path.join(output, "browser-results.json"), JSON.stringify({ scope: "mocked UI + real server quote/order code; not database, RLS or hosted proof", checks, orders: orders.map(({ order_reference, total_kobo, meal_plan_substitution_count }) => ({ order_reference, total_kobo, meal_plan_substitution_count })), axeViolations }, null, 2));
  assert.deepEqual(serious, [], "no serious or critical axe violations");
  console.log(`axe: ${axeViolations.length} violation(s), none serious or critical`);
  console.log(`PASS ${checks.length}/${checks.length} Meal Plan v2 end-to-end browser checks`);
} catch (error) {
  console.error("FAIL diagnostics:", JSON.stringify({ unexpected, errors, adminWrites: adminWrites.map(({ name, method, id, body }) => ({ name, method, id, keys: body && Object.keys(body) })) }, null, 2));
  throw error;
} finally {
  await browser?.close();
  for (const server of servers) await server.close();
}
