// Browser integration with mocked HTTP, database persistence, and Paystack.
// Real UI + order validation/pricing/snapshots; NOT hosted or database launch proof.
/* global window, document */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { createServer } from "vite";
import { createAuthoritativeOrder } from "../supabase/functions/_shared/order/engine.js";
import { resolveFixedMealPlan } from "../supabase/functions/_shared/order/mealPlan.js";
import { buildMealPlanQuoteContext } from "../supabase/functions/_shared/order/mealPlanQuote.js";
import { quoteMealPlans } from "../supabase/functions/quote-meal-plan/handler.js";
import { createWhatsappOrder } from "../supabase/functions/create-whatsapp-order/handler.js";
import { createPaystackCheckout } from "../supabase/functions/initialize-paystack/handler.js";
import { canTransitionFulfilmentStatus } from "../packages/domain/src/orders.js";

const layoutOnly = process.env.NUEDE_BROWSER_PHASE === "layout";
const output = path.resolve("coverage/cycle18");
await mkdir(output, { recursive: true });
process.env.VITE_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY = "cycle18-browser-public-fixture";
import { id, category, meal, addons, variant, grouped, products, zone, settings, user, token } from "./cycle18-browser-fixtures.mjs";
let persona = "owner";
let analyticsFailure = false;
const orders = [];
const reports = [];
const violations = [];
const layoutViolations = [];
const exceptions = [];
const servers = [];
const payloads = [];
const imageUploads = [];
const deliveryZones = [zone];
// Fixed meal plans (Cycle 4): two hidden, unpriced plans; Lean is one day of
// breakfast and lunch so the schedule editor stays small.
const mealPlanBase = { tagline: "", description: "Fixture plan", image_path: null, price_kobo: null, goal_keys: [], status: "hidden", updated_at: new Date().toISOString() };
const mealPlans = [
  { ...mealPlanBase, id: id(500), slug: "nuede-lean", name: "Nuede Lean", duration_days: 1, included_slots: ["breakfast", "lunch"], goal_keys: ["lose_weight"], sort_order: 10, meal_plan_items: [] },
  { ...mealPlanBase, id: id(501), slug: "nuede-build", name: "Nuede Build", duration_days: 5, included_slots: ["breakfast", "lunch", "dinner"], goal_keys: ["build_muscle"], sort_order: 20, meal_plan_items: [] },
  // Cycle 5 storefront journeys: two published plans. Gain contains dairy (meal)
  // and egg (option, whose allergens are unconfirmed); Nourish contains dairy
  // only. Meal Plan v2: `price_kobo` is deprecated and ignored; plans cost the
  // sum of their meals (₦17,000 for Gain, ₦8,000 for Nourish; no discount
  // rule is set here). No fixture meal is tagged for a swap slot, so a plan
  // with a selected allergen (or an unconfirmed meal) can't be made safe.
  { ...mealPlanBase, id: id(502), slug: "nuede-gain", name: "Nuede Gain", tagline: "Energy-rich days", status: "available", price_kobo: 3000000, duration_days: 1, included_slots: ["breakfast", "lunch"], goal_keys: ["gain_weight"], sort_order: 30, meal_plan_items: [
    { id: id(610), day_number: 1, meal_slot: "breakfast", product_id: meal.id, variant_id: null, product: meal, variant: null },
    { id: id(611), day_number: 1, meal_slot: "lunch", product_id: grouped.id, variant_id: variant.id, product: grouped, variant },
  ] },
  { ...mealPlanBase, id: id(503), slug: "nuede-nourish", name: "Nuede Nourish", tagline: "Everyday balance", status: "available", price_kobo: 1500000, duration_days: 1, included_slots: ["breakfast"], goal_keys: ["eat_better"], sort_order: 50, meal_plan_items: [
    { id: id(612), day_number: 1, meal_slot: "breakfast", product_id: meal.id, variant_id: null, product: meal, variant: null },
  ] },
];
const nourishPlan = mealPlans[3];
const scheduleSaves = [];
let browser;

function orderContext() { return { products, variants: [variant], addons, assignments: addons.map((addon) => ({ product_id: grouped.id, addon_id: addon.id })), deliveryZone: zone, checkoutSettings: settings }; }
async function persist(_client, snapshot) {
  const order = { ...structuredClone(snapshot.order), id: id(1000 + orders.length), order_reference: `NUE-QA${1000 + orders.length}`, payment_status: "unpaid", fulfilment_status: "pending", created_at: new Date().toISOString(), updated_at: new Date().toISOString(), order_items: snapshot.items.map((item, i) => ({ ...structuredClone(item), id: id(2000 + orders.length * 10 + i), order_item_addons: item.addons.map((addon, j) => ({ ...addon, id: id(3000 + j) })) })), payments: [] };
  orders.push(order);
  return { order_id: order.id, order_reference: order.order_reference, created_at: order.created_at, payment_status: order.payment_status, fulfilment_status: order.fulfilment_status };
}
/**
 * Meal Plan v2: the server quote context (plans, schedules, swap catalog,
 * costs, pricing rules) built from the fixture rows, exactly as
 * `loadMealPlanQuoteContext` would build it from the database.
 */
function quoteContext() {
  return buildMealPlanQuoteContext({
    plans: mealPlans.map(({ id, name, status, duration_days, included_slots }) => ({ id, name, status, duration_days, included_slots })),
    items: mealPlans.flatMap((plan) => plan.meal_plan_items.map(({ day_number, meal_slot, product_id, variant_id }) => ({ meal_plan_id: plan.id, day_number, meal_slot, product_id, variant_id }))),
    products: products.map((product) => ({ id: product.id, name: product.name, product_type: product.product_type, status: product.status, price_kobo: product.price_kobo, calories: product.calories, sort_order: product.sort_order, default_variant_id: product.default_variant_id ?? null, allergens: product.allergens, allergens_confirmed: product.allergens_confirmed, meal_slots: product.meal_slots ?? [], category: { is_enabled: category.is_enabled } })),
    variants: [{ id: variant.id, product_id: variant.product_id, name: variant.name, status: variant.status, price_kobo: variant.price_kobo, calories: variant.calories, sort_order: variant.sort_order, allergens: variant.allergens, allergens_confirmed: variant.allergens_confirmed }],
    costs: [],
    settings: { discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null },
  });
}
/** Resolves a fixture plan through the real server rule function (swaps, calculated price, signature, start window). */
async function loadFixtureMealPlan(_client, request) {
  return resolveFixedMealPlan(request, quoteContext());
}
const createOrder = (candidate, client, dependencies = {}) => createAuthoritativeOrder(candidate, client, { loadContext: async () => orderContext(), loadMealPlan: loadFixtureMealPlan, persist, ...dependencies });
function analytics() {
  const paid = orders.filter((order) => order.payment_status === "paid");
  const revenue = paid.reduce((total, order) => total + order.total_kobo, 0);
  return { order_activity: { total_orders: orders.length, cancelled_orders: 0, failed_payments: 0 }, order_type_sales: ["cart", "meal_plan"].map((type) => ({ order_type: type, paid_orders: paid.filter((o) => o.order_type === type).length, revenue_kobo: String(paid.filter((o) => o.order_type === type).reduce((sum, o) => sum + o.total_kobo, 0)) })), summary: { revenue_kobo: String(revenue), paid_orders: paid.length, average_order_value_kobo: String(paid.length ? Math.round(revenue / paid.length) : 0), items_sold: paid.flatMap((o) => o.order_items).reduce((s, i) => s + i.quantity, 0) }, daily_sales: [{ date: "2026-09-04", revenue_kobo: String(revenue), paid_orders: paid.length }], product_sales: [], variant_sales: [], addon_sales: [], delivery_zone_sales: paid.length ? [{ delivery_zone_id: zone.id, delivery_zone_name: zone.name, revenue_kobo: String(revenue), paid_orders: paid.length, delivery_fee_kobo: String(paid.length * zone.fee_kobo) }] : [], payment_method_sales: paid.length ? [{ payment_method: "paystack", revenue_kobo: String(revenue), revenue_share_percent: 100 }] : [] };
}
async function mock(route) {
  const request = route.request(); const url = new URL(request.url()); const table = url.pathname.split("/").at(-1);
  const respond = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data), headers: { "access-control-allow-origin": "*", "content-range": "0-0/0" } });
  if (request.method() === "OPTIONS") return respond({});
  if (url.pathname.startsWith("/storage/v1/object/product-images/") && request.method() === "POST") {
    console.log("NUEDE image: intercepted upload");
    assert.match(request.postDataBuffer().toString(), /31536000/);
    assert.equal(request.headers()["x-upsert"], "false");
    imageUploads.push(url.pathname);
    return respond({ Key: url.pathname.split("/object/")[1] });
  }
  if (table === "token") return respond({ access_token: token, refresh_token: "qa-refresh", token_type: "bearer", expires_in: 3600, user });
  if (table === "user") return persona === "expired" ? respond({ message: "Expired", code: "bad_jwt" }, 401) : respond(user);
  if (table === "logout") return respond({});
  if (table === "admin_users") return respond(persona === "nonadmin" ? null : { ...user, display_name: "QA administrator with a long display name", role: persona === "editor" ? "editor" : persona === "owner" ? "owner" : "admin", is_active: persona !== "inactive" });
  if (table === "products") return respond(products);
  if (table === "categories") return respond([category]);
  if (table === "product_addons") return respond(addons);
  if (table === "delivery_zones") {
    if (request.method() === "POST") {
      const candidate = request.postDataJSON();
      const created = { ...candidate, id: id(900 + deliveryZones.length), updated_at: new Date().toISOString() };
      deliveryZones.push(created);
      return respond(created, 201);
    }
    if (request.method() === "DELETE") {
      const targetId = url.searchParams.get("id")?.replace(/^eq\./, "");
      const index = deliveryZones.findIndex((candidate) => candidate.id === targetId);
      return respond(index < 0 ? null : deliveryZones.splice(index, 1)[0]);
    }
    if (request.method() === "PATCH") {
      const targetId = url.searchParams.get("id")?.replace(/^eq\./, "");
      const current = deliveryZones.find((candidate) => candidate.id === targetId);
      Object.assign(current, request.postDataJSON(), { updated_at: new Date().toISOString() });
      return respond(current);
    }
    return respond(deliveryZones);
  }
  if (table === "checkout_payment_options" || table === "checkout_settings") return respond(settings);
  // Meal Plan v2: admin-only cost and pricing reads (no costs, rules off), and
  // the public quote answered by the real server quote code.
  if (table === "meal_costs") return respond([]);
  if (table === "meal_plan_pricing_settings") return respond({ id: true, discount_bps: 0, min_margin_bps: 0, min_price_per_meal_kobo: null, updated_at: new Date().toISOString(), updated_by: null });
  if (table === "quote-meal-plan") {
    try { return respond(await quoteMealPlans(request.postDataJSON(), null, { loadContext: async () => quoteContext() })); }
    catch (error) { return respond({ error: { code: error.code, message: error.message } }, error.status || 500); }
  }
  if (["published_testimonials", "testimonials", "feedback"].includes(table)) return respond([]);
  if (table === "meal_plans") {
    const targetId = url.searchParams.get("id")?.replace(/^eq\./, "");
    const target = mealPlans.find((plan) => plan.id === targetId);
    if (request.method() === "PATCH") { Object.assign(target, request.postDataJSON(), { updated_at: new Date().toISOString() }); return respond({ id: target.id }); }
    return respond(targetId ? target : mealPlans);
  }
  if (table === "save_meal_plan_schedule") {
    const body = request.postDataJSON(); scheduleSaves.push(body);
    const target = mealPlans.find((plan) => plan.id === body.p_plan_id);
    Object.assign(target, { duration_days: body.p_duration_days, included_slots: body.p_included_slots, meal_plan_items: body.p_items.map((item, index) => ({ ...item, id: id(600 + index), product: products.find((product) => product.id === item.product_id), variant: null })) });
    return respond(null);
  }
  if (table === "list_admin_orders") return respond(orders.map((o) => ({ ...o, meal_plan_name: o.meal_plan_name ?? null, has_allergies: (o.customer_allergies?.length || 0) > 0 || Boolean(o.customer_allergies_other?.trim()), total_count: orders.length, item_count: o.order_items.length })));
  if (table === "orders") return respond(orders.find((o) => `eq.${o.order_reference}` === url.searchParams.get("order_reference")) || null);
  if (table === "get_admin_sales_analytics") return analyticsFailure ? respond({ message: "fixture outage" }, 503) : respond(analytics());
  if (table === "update_order_fulfilment_status") {
    const body = request.postDataJSON(); const order = orders.find((o) => o.id === body.p_order_id);
    assert.equal(canTransitionFulfilmentStatus(order.fulfilment_status, body.p_next_status), true);
    order.fulfilment_status = body.p_next_status;
    return respond(order);
  }
  if (table === "delete_admin_order") {
    const body = request.postDataJSON();
    if (persona !== "owner") return respond({ message: "OWNER_ACCESS_REQUIRED" }, 403);
    const index = orders.findIndex((order) => order.id === body.p_order_id);
    if (index < 0) return respond({ message: "ORDER_NOT_FOUND" }, 404);
    if (orders[index].order_reference !== body.p_confirmation) return respond({ message: "ORDER_DELETE_CONFIRMATION_MISMATCH" }, 400);
    const [deleted] = orders.splice(index, 1);
    return respond({ order_id: deleted.id, order_reference: deleted.order_reference, deleted: true });
  }
  if (table === "create-whatsapp-order" || table === "initialize-paystack") {
    const candidate = request.postDataJSON(); payloads.push(candidate);
    try {
      if (table === "create-whatsapp-order") return respond({ order: await createWhatsappOrder(candidate, null, { recipient: "2348000000000", createOrder }) }, 201);
      const reference = `NUE-QA-PAY-${orders.length}`;
      const payment = await createPaystackCheckout(candidate, null, {
        storefrontUrl: "http://127.0.0.1:5375/", secretKey: "fixture-only", createOrder, createReference: () => reference,
        persistAttempt: async (client, snapshot) => { const saved = await persist(client, snapshot); const order = orders.at(-1); order.payment_status = "pending"; order.payments.push({ id: id(4000 + orders.length), status: "pending", verification_status: "unverified", provider_reference: reference, amount_kobo: order.total_kobo, provider: "paystack", payment_method: "paystack", created_at: order.created_at }); return { ...saved, payment_status: "pending", payment_id: order.payments[0].id, provider_reference: reference }; },
        initializeTransaction: async () => ({ authorization_url: `https://checkout.paystack.com/${reference}` }),
      });
      return respond({ payment }, 201);
    } catch (error) { return respond({ error: { code: error.code, message: error.message } }, error.status || 500); }
  }
  if (table === "verify-paystack-payment") {
    const { reference } = request.postDataJSON(); const order = orders.find((o) => o.payments[0]?.provider_reference === reference);
    if (!order) return respond({ error: { code: "PAYMENT_NOT_FOUND", message: "Payment not found" } }, 404);
    return respond({ payment: { status: order.payment_status, paymentStatus: order.payment_status, amountKobo: order.total_kobo, orderReference: order.order_reference, paymentReference: reference, fulfilmentStatus: order.fulfilment_status } });
  }
  throw new Error(`Unexpected fixture request: ${request.method()} ${url.pathname}`);
}
async function start(app, port) {
  const server = await createServer({ root: path.resolve(`apps/${app}`), server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await server.listen(); servers.push(server); return `http://127.0.0.1:${port}`;
}
async function check(page, label, { axe = true } = {}) {
  await page.getByRole("heading").first().waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("vite-error-overlay").count(), 0, label);
  if (!await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)) {
    const elements = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > window.innerWidth + 1 && !e.closest("[aria-hidden=true]"); }).slice(0, 20).map((e) => ({ tag: e.tagName, text: e.textContent.slice(0, 100), classes: e.className })));
    layoutViolations.push({ label, metrics: await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth })), elements });
    await page.screenshot({ path: path.join(output, label.replace(/[^a-z0-9]/gi, "-") + ".png") });
  }
  if (axe) {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    for (const item of result.violations) violations.push({ label, id: item.id, impact: item.impact, nodes: item.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })) });
  }
  reports.push(label);
  if (/^(storefront home|admin dashboard) (390|1440)$/.test(label)) await page.screenshot({ path: path.join(output, label.replaceAll(" ", "-") + ".png"), fullPage: true });
}
async function fillCheckout(page, method) {
  await page.getByLabel("Full name", { exact: false }).fill("QA customer");
  await page.getByLabel("Phone number", { exact: false }).fill("08000000000");
  await page.getByLabel("Email", { exact: true }).fill("qa-customer@example.com");
  await page.getByLabel("Street address", { exact: false }).fill("18 QA Street, Abuja");
  await page.getByLabel("Delivery area", { exact: false }).selectOption(zone.id);
  await page.getByRole("radio", { name: method === "paystack" ? /Pay with Paystack/ : /Continue on WhatsApp/ }).check();
}
async function addGrouped(page, submit = "Add to basket") {
  await page.getByRole("radio", { name: /QA rice option/ }).check();
  for (const addon of addons) await page.getByRole("checkbox", { name: new RegExp(addon.name) }).check();
  await page.getByRole("button", { name: submit, exact: true }).click();
}
try {
  browser = await chromium.launch({ headless: true, channel: process.env.NUEDE_BROWSER_CHANNEL || "msedge" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(10000);
  await context.route("http://127.0.0.1:54321/**", async (route) => { try { await mock(route); } catch (error) { exceptions.push(error.message); await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Fixture failure" }) }); } });
  await context.route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Mock WhatsApp handoff</h1>" }));
  await context.routeWebSocket("**/realtime/**", (socket) => socket.close());
  await context.route("https://checkout.paystack.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Mock hosted Paystack</h1>" }));
  const page = await context.newPage(); page.on("pageerror", (e) => exceptions.push(e.message));
  const storefront = await start("storefront", 5375);
  await page.goto(storefront); await page.getByRole("button", { name: "Quick add QA standard meal", exact: true }).waitFor();
  await check(page, "storefront initial render");
  console.log("PASS storefront browser startup");
  const adminPage = await context.newPage(); adminPage.on("pageerror", (e) => exceptions.push(e.message));
  const admin = await start("admin", 5374);
  await adminPage.goto(`${admin}/orders`); await adminPage.getByRole("button", { name: "Sign in", exact: true }).waitFor(); await check(adminPage, "admin guarded startup");
  console.log("PASS admin browser startup and logged-out guard");
  for (const route of ["dashboard", "menu", "orders", "analytics", "delivery", "testimonials", "feedback", "settings"]) {
    await adminPage.goto(`${admin}/${route}`); await adminPage.getByRole("button", { name: "Sign in", exact: true }).waitFor(); assert.ok(adminPage.url().includes("/login"));
  }
  await adminPage.getByLabel("Email address", { exact: false }).fill(user.email);
  await adminPage.getByLabel("Password", { exact: false }).fill("QA-browser-only-123!");
  await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await adminPage.getByRole("heading", { name: "Settings", exact: true }).waitFor();

  await adminPage.goto(`${admin}/menu`);
  await adminPage.getByRole("button", { name: "Add-ons", exact: true }).click();
  const addonDialog = adminPage.getByRole("dialog", { name: "Manage add-ons", exact: true });
  await addonDialog.getByRole("heading", { name: "Manage add-ons", exact: true }).waitFor();
  for (const width of [320, 390, 768, 1024, 1440]) {
    await adminPage.setViewportSize({ width, height: 900 });
    const bounds = await addonDialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, left: rect.left, right: rect.right, viewportWidth: window.innerWidth };
    });
    assert.ok(bounds.scrollWidth <= bounds.clientWidth, `add-on dialog overflows horizontally at ${width}px`);
    assert.ok(bounds.left >= 0 && bounds.right <= bounds.viewportWidth, `add-on dialog is clipped at ${width}px`);
    await check(adminPage, `admin add-on dialog ${width}`, { axe: width === 320 || width === 1440 });
  }
  await adminPage.screenshot({ path: path.join(output, "admin-add-on-dialog-1440.png") });
  await addonDialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await adminPage.setViewportSize({ width: 1440, height: 1000 });
  await adminPage.locator("span", { hasText: /^Allergens not confirmed$/ }).first().waitFor();
  console.log("PASS admin menu flags meals whose allergens are not confirmed");

  // Fixed meal plans (Cycle 4): open the section, fill a cell, save the
  // schedule in one RPC and see Publish stay blocked with its reasons.
  await adminPage.getByRole("link", { name: "Meal Plans", exact: true }).first().click();
  await adminPage.getByRole("heading", { name: "Meal Plans", exact: true }).waitFor();
  const leanCard = adminPage.getByRole("article").filter({ has: adminPage.getByRole("heading", { name: "Nuede Lean", exact: true }) });
  assert.equal(await leanCard.getByRole("button", { name: "Publish", exact: true }).isDisabled(), true, "an empty plan cannot be published");
  // Meal Plan v2 (Cycle 11): plans have no fixed price, so the reason is the empty schedule.
  await leanCard.getByText("Fill every meal before publishing: 0 of 2 filled.", { exact: true }).waitFor();
  await leanCard.getByRole("button", { name: "Edit meals", exact: true }).click();
  const scheduleDialog = adminPage.getByRole("dialog", { name: "Edit Nuede Lean meals", exact: true });
  await scheduleDialog.getByLabel("Breakfast, day 1", { exact: true }).selectOption(meal.id);
  await scheduleDialog.getByText("Plan contains:", { exact: true }).waitFor();
  await scheduleDialog.getByRole("list", { name: "Plan allergens" }).getByText("Dairy", { exact: true }).waitFor();
  await check(adminPage, "admin meal plan schedule dialog");
  await scheduleDialog.getByRole("button", { name: "Save meals", exact: true }).click();
  await scheduleDialog.waitFor({ state: "detached" });
  assert.deepEqual(scheduleSaves.at(-1), { p_plan_id: id(500), p_duration_days: 1, p_included_slots: ["breakfast", "lunch"], p_items: [{ day_number: 1, meal_slot: "breakfast", product_id: meal.id, variant_id: null }] }, "the whole schedule is saved in one RPC");
  await leanCard.getByText("Fill every meal before publishing: 1 of 2 filled.", { exact: true }).waitFor();
  assert.equal(await leanCard.getByRole("button", { name: "Publish", exact: true }).isDisabled(), true, "Publish stays blocked while the schedule is incomplete");
  await adminPage.getByRole("heading", { name: "Recommendation preview" }).waitFor();
  await check(adminPage, "admin meal plans 1440");
  console.log("PASS admin meal plans: schedule edit saved atomically, Publish blocked with reasons");

  if (!layoutOnly) {
    await adminPage.goto(`${admin}/delivery`);
    await adminPage.getByRole("button", { name: "Add delivery area", exact: true }).first().click();
    const addAreaDialog = adminPage.locator("dialog[open]");
    await addAreaDialog.getByRole("heading", { name: "Add delivery area", exact: true }).waitFor();
    await addAreaDialog.getByLabel("Area name", { exact: false }).fill("QA Maitama");
    await addAreaDialog.getByLabel("Delivery fee (NGN)", { exact: false }).fill("1800.50");
    await addAreaDialog.getByRole("button", { name: "Add delivery area", exact: true }).click();
    const addedArea = adminPage.getByRole("listitem").filter({ hasText: "QA Maitama" });
    await addedArea.getByRole("heading", { name: "QA Maitama", exact: true }).waitFor();
    assert.equal(deliveryZones.at(-1).fee_kobo, 180050);
    assert.equal(deliveryZones.at(-1).is_active, true);
    await addedArea.getByRole("button", { name: "Delete", exact: true }).click();
    const deleteAreaDialog = adminPage.getByRole("dialog", { name: "Delete delivery area?" });
    await deleteAreaDialog.getByRole("button", { name: "Delete area", exact: true }).click();
    await addedArea.waitFor({ state: "detached" });
    assert.equal(deliveryZones.some((candidate) => candidate.name === "QA Maitama"), false);
    reports.push("delivery-area create and confirmed delete (mocked Supabase)");

    adminPage.on("console", (message) => { if (message.text().startsWith("NUEDE image:")) console.log(message.text()); });
    let imageTimeout;
    const imageResult = await Promise.race([adminPage.evaluate(async (entityId) => {
      console.log("NUEDE image: importing adapter");
      const { prepareCatalogImage, uploadCatalogImage } = await import("/src/features/catalog/api/imageApi.js");
      console.log("NUEDE image: creating source");
      const canvas = document.createElement("canvas"); canvas.width = 2400; canvas.height = 1200;
      const context = canvas.getContext("2d"); context.fillStyle = "#245c3e"; context.fillRect(0, 0, 2400, 1200);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg"));
      const file = new window.File([blob], "fixture.jpg", { type: "image/jpeg" });
      console.log("NUEDE image: optimizing");
      const optimized = await prepareCatalogImage(file); const decoded = await window.createImageBitmap(optimized);
      const result = { type: optimized.type, width: decoded.width, height: decoded.height, rejected: [] }; decoded.close();
      for (const candidate of [new window.File(["text"], "bad.txt", { type: "text/plain" }), new window.File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }), new window.File(["corrupt"], "bad.png", { type: "image/png" })]) {
        console.log(`NUEDE image: rejecting ${candidate.name}`);
        try { await prepareCatalogImage(candidate); result.rejected.push(false); } catch { result.rejected.push(true); }
      }
      console.log("NUEDE image: uploading");
      result.paths = [];
      result.paths.push(await uploadCatalogImage({ file, entityType: "product", entityId }));
      result.paths.push(await uploadCatalogImage({ file, entityType: "product", entityId }));
      return result;
    }, grouped.id), new Promise((_, reject) => { imageTimeout = setTimeout(() => reject(new Error("Image processing/upload fixture exceeded 30 seconds")), 30000); })]).finally(() => clearTimeout(imageTimeout));
    assert.equal(imageResult.type, "image/webp"); assert.equal(imageResult.width, 1600); assert.equal(imageResult.height, 800);
    assert.deepEqual(imageResult.rejected, [true, true, true]); assert.notEqual(imageResult.paths[0], imageResult.paths[1]); assert.equal(imageUploads.length, 2);
    reports.push("catalog image WebP/downscale/rejection and unique long-cache upload contract (mocked Storage)");

    await page.goto(`${storefront}/menu`);
    await page.getByLabel("Search the menu", { exact: true }).fill("grouped");
    await page.getByRole("button", { name: "Choose QA grouped bowl", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Customize QA standard meal", exact: true }).count(), 0);
    await page.getByLabel("Search the menu", { exact: true }).fill("");
    await page.getByRole("button", { name: "Meals with options", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Customize QA standard meal", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Meals with options", exact: true }).click();
    await page.getByRole("button", { name: "QA kitchen", exact: true }).click();
    await page.getByRole("button", { name: "Customize QA standard meal", exact: true }).waitFor();
    await page.getByRole("button", { name: "Available only", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "View details for QA sold out", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Save QA grouped bowl", exact: true }).click();
    await page.goto(`${storefront}/saved`); await page.getByRole("button", { name: "Choose QA grouped bowl", exact: true }).waitFor();
    await page.reload(); await page.getByRole("button", { name: "Remove QA grouped bowl from saved meals", exact: true }).click();
    await check(page, "performance saved meal persistence and removal");
    reports.push("menu search, category and composed filters after memoization");
    await page.goto(`${storefront}/menu`);
    for (let i = 0; i < 2; i++) {
      await page.getByRole("button", { name: "Customize QA standard meal", exact: true }).click();
      await page.getByRole("button", { name: "Add to basket", exact: true }).click();
    }
    await page.getByRole("button", { name: /Open basket, 2 items/ }).click();
    assert.equal(await page.locator("dialog[open] li").count(), 1, "identical configurations merge");
    await page.getByRole("button", { name: "Increase QA standard meal quantity", exact: true }).click();
    await page.getByRole("button", { name: "Decrease QA standard meal quantity", exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Increase quantity", exact: true }).click();
    await page.getByRole("button", { name: "Update basket", exact: true }).click();
    await page.keyboard.press("Escape"); await page.reload();
    await page.getByRole("button", { name: /Open basket, 3 items/ }).click();
    await check(page, "performance basket merge, quantity, edit and persisted result");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("heading", { name: "Your basket is empty", exact: true }).waitFor();
    await page.keyboard.press("Escape");
  }

  for (const scenario of (layoutOnly ? [] : ["standard-whatsapp", "standard-paystack", "grouped-paystack"])) {
    const groupedFlow = scenario.startsWith("grouped"); const method = scenario.endsWith("paystack") ? "paystack" : "whatsapp";
    await page.goto(`${storefront}/menu`);
    if (groupedFlow) {
      await page.getByRole("button", { name: "Choose QA grouped bowl", exact: true }).click();
      for (const width of [320, 390]) { await page.setViewportSize({ width, height: 900 }); await check(page, `grouped configuration dialog ${width}`); }
      await page.setViewportSize({ width: 1440, height: 1000 }); await addGrouped(page);
    }
    else { await page.getByRole("button", { name: "Customize QA standard meal", exact: true }).click(); await page.getByRole("button", { name: "Add to basket", exact: true }).click(); }
    await page.reload();
    await page.getByRole("button", { name: /Open basket, 1 item/ }).click();
    await check(page, `${scenario} persisted basket`);
    await page.getByRole("link", { name: /checkout/i }).last().click();
    await fillCheckout(page, method); await check(page, `${scenario} checkout`);
    if (groupedFlow) {
      for (const width of [320, 390, 768, 1024, 1440]) { await page.setViewportSize({ width, height: 900 }); await check(page, `${scenario} filled checkout ${width}`, { axe: width === 320 || width === 1440 }); }
      await page.screenshot({ path: path.join(output, `${scenario}-checkout.png`), fullPage: true });
    }
    const before = orders.length;
    await page.getByRole("button", { name: method === "paystack" ? "Pay with Paystack" : "Continue on WhatsApp", exact: true }).click();
    if (method === "paystack") {
      await page.waitForURL("https://checkout.paystack.com/**");
      const order = orders.at(-1);
      assert.equal(order.payment_status, "pending");
      // Explicit fixture transition: this does NOT verify a real provider payment.
      order.payment_status = "paid"; Object.assign(order.payments[0], { status: "paid", verification_status: "verified", verified_at: new Date().toISOString() });
      await page.goto(`${storefront}/payment?reference=${order.payments[0].provider_reference}`);
      await page.getByRole("heading", { name: "Payment confirmed", exact: true }).waitFor();
    } else {
      await page.getByText(/NUE-QA\d+/).first().waitFor();
      assert.equal(orders.at(-1).payment_status, "unpaid");
    }
    assert.equal(orders.length, before + 1);
    const order = orders.at(-1);
    assert.equal(order.total_kobo, (groupedFlow ? 1100000 : 800000) + 200000);
    await adminPage.goto(`${admin}/orders/${order.order_reference}`);
    await adminPage.getByRole("button", { name: "Mark Confirmed", exact: true }).waitFor();
    await check(adminPage, `${scenario} admin snapshots`);
    for (const state of ["Confirmed", "Preparing", "Ready", "Out for delivery", "Delivered"]) await adminPage.getByRole("button", { name: `Mark ${state}`, exact: true }).click();
    await adminPage.getByText("This order is in a terminal fulfilment state.", { exact: false }).waitFor();
    assert.equal(order.fulfilment_status, "delivered");
    assert.equal(order.payment_status, method === "paystack" ? "paid" : "unpaid");
    console.log(`PASS mocked browser journey: ${scenario}`);
  }
  if (layoutOnly) {
    for (let i=0;i<3;i++) await createOrder({ orderType: "cart", customer: { fullName: "QA customer", phone: "08000000000", email: "qa@example.com", address: "18 QA Street", landmark: "" }, deliveryZoneId: zone.id, paymentMethod: "whatsapp", items: [{ productId: meal.id, variantId: null, addonIds: [], quantity: 1 }] }, null);
  }
  if (!layoutOnly) assert.equal(payloads.length, 3);
  assert.ok(payloads.every((p) => p.orderType === "cart"), "the basket journeys submit cart contracts unchanged");

  if (!layoutOnly) {
    // Fixed meal plans, updated for Meal Plan v2 (Cycle 12). Journey 1: the old
    // planner URL redirects, the quiz recommends a plan that is safe for the
    // declared allergen, a plan that can't be made safe blocks checkout with
    // the dietitian's number (no acknowledge-and-order-anyway), and the safe
    // plan is ordered through WhatsApp at its calculated price.
    await page.goto(`${storefront}/planner`);
    await page.waitForURL(`${storefront}/meal-plans`);
    await page.getByRole("heading", { name: "What's your main goal?", exact: true }).waitFor();
    await page.getByText("Step 1 of 2", { exact: true }).waitFor();
    await check(page, "meal plan quiz step 1");
    await page.getByRole("radio", { name: "Gain weight", exact: true }).check();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("heading", { name: "Any food allergies?", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "meal-plan-quiz-step-title", "focus moves to the new step heading");
    await page.getByRole("checkbox", { name: "Eggs", exact: true }).check();
    await page.getByRole("checkbox", { name: "Other allergies", exact: true }).check();
    await page.getByLabel("Your other allergies", { exact: true }).waitFor();
    await page.getByRole("checkbox", { name: "Other allergies", exact: true }).uncheck();
    await check(page, "meal plan quiz step 2");
    await page.getByRole("button", { name: "See my recommendation", exact: true }).click();
    const result = page.getByRole("region", { name: "Our recommendation for you" });
    await result.getByRole("heading", { name: "Nuede Nourish", exact: true }).waitFor();
    await result.getByText("Closest safe match for your goal: Gain weight · Contains none of your declared allergens", { exact: true }).waitFor();
    assert.match(await page.locator('[role="status"][aria-live="polite"]').first().textContent(), /We recommend Nuede Nourish/);
    const gainCard = page.getByRole("article", { name: "Nuede Gain" });
    await gainCard.getByText(/We can't make every meal in this plan safe for your allergies/).waitFor();
    await check(page, "meal plan recommendation and all plans");
    await gainCard.getByRole("link", { name: "View plan Nuede Gain" }).click();
    await page.waitForURL(`${storefront}/meal-plans/nuede-gain`);
    await page.getByRole("heading", { level: 1, name: "Nuede Gain" }).waitFor();
    const gainPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Order this plan" }) });
    await gainPanel.getByRole("alert").filter({ hasText: "+234 907 601 0745" }).waitFor();
    assert.equal(await page.locator('a[href="tel:+2349076010745"]').count() > 0, true, "the blocking alert gives the dietitian's number");
    assert.equal(await gainPanel.getByRole("button", { name: /Continue to checkout/ }).isDisabled(), true, "a plan that can't be made safe cannot continue");
    await check(page, "meal plan detail that can't be made safe");
    await page.goto(`${storefront}/meal-plans/nuede-nourish`);
    await page.getByRole("heading", { level: 1, name: "Nuede Nourish" }).waitFor();
    assert.equal(await page.getByLabel(/I've read this allergy guidance/).count(), 0, "selected allergens need no acknowledgement");
    await page.getByRole("button", { name: /Continue to checkout/ }).click();
    await page.waitForURL(`${storefront}/checkout?source=meal-plan`);
    await page.getByRole("heading", { name: "Your meal plan", exact: true }).first().waitFor();
    await page.getByText("Declared allergies:", { exact: true }).waitFor();
    await fillCheckout(page, "whatsapp");
    await check(page, "meal plan checkout");
    let before = orders.length;
    await page.getByRole("button", { name: "Continue on WhatsApp", exact: true }).click();
    await page.getByText(/NUE-QA\d+/).first().waitFor();
    assert.equal(orders.length, before + 1);
    let planPayload = payloads.at(-1);
    assert.deepEqual(Object.keys(planPayload).sort(), ["customer", "deliveryZoneId", "mealPlanId", "orderType", "paymentMethod", "preferences", "quoteSignature", "startDate"]);
    assert.equal(planPayload.mealPlanId, nourishPlan.id);
    assert.deepEqual(planPayload.preferences, { goal: "gain_weight", allergies: ["egg"], otherAllergies: "", allergyAcknowledged: false });
    let planOrder = orders.at(-1);
    assert.equal(planOrder.order_type, "meal_plan");
    assert.equal(planOrder.meal_plan_name, "Nuede Nourish");
    assert.equal(planOrder.total_kobo, meal.price_kobo + zone.fee_kobo * nourishPlan.duration_days, "calculated plan price plus delivery for each plan day");
    assert.equal(planOrder.meal_plan_substitution_count, 0);
    assert.deepEqual(planOrder.customer_allergies, ["egg"]);
    assert.equal(await page.evaluate(() => window.localStorage.getItem("nuede:v2:meal-plan-selection")), null, "selection and answers clear after ordering");
    await adminPage.goto(`${admin}/orders/${planOrder.order_reference}`);
    await adminPage.getByRole("heading", { name: "Allergies declared", exact: true }).waitFor();
    await adminPage.getByRole("list", { name: "Declared allergens" }).getByText("Eggs", { exact: true }).waitFor();
    await adminPage.getByText("Nuede Nourish", { exact: true }).first().waitFor();
    reports.push("meal plans: planner redirect, quiz, safe recommendation, unsafe plan blocked with dietitian, WhatsApp order at calculated price, admin allergy panel");
    console.log("PASS mocked browser journey: meal-plan quiz → unsafe plan blocked → safe plan via WhatsApp");

    // Journey 2: a Paystack plan order is charged the calculated plan price plus delivery.
    await page.goto(`${storefront}/meal-plans/nuede-nourish`);
    await page.getByRole("heading", { level: 1, name: "Nuede Nourish" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Allergy guidance" }).count(), 0, "no guidance without a conflict");
    await page.getByRole("button", { name: "Continue to checkout" }).click();
    await page.waitForURL(`${storefront}/checkout?source=meal-plan`);
    await fillCheckout(page, "paystack");
    before = orders.length;
    await page.getByRole("button", { name: "Pay with Paystack", exact: true }).click();
    await page.waitForURL("https://checkout.paystack.com/**");
    assert.equal(orders.length, before + 1);
    planPayload = payloads.at(-1);
    assert.equal(planPayload.orderType, "meal_plan");
    assert.equal(planPayload.paymentMethod, "paystack");
    planOrder = orders.at(-1);
    assert.equal(planOrder.total_kobo, meal.price_kobo + zone.fee_kobo * nourishPlan.duration_days);
    assert.equal(planOrder.payments[0].amount_kobo, meal.price_kobo + zone.fee_kobo * nourishPlan.duration_days);
    reports.push("meal plans: Paystack plan order charged the calculated plan price plus delivery");
    console.log("PASS mocked browser journey: meal-plan Paystack");

    // Journey 3: when no plan can be made safe (every plan has dairy and no
    // fixture meal is tagged as a swap) there is no recommendation, only the
    // dietitian guidance.
    await page.goto(`${storefront}/meal-plans`);
    await page.getByRole("radio", { name: "Eat better or improve general wellness", exact: true }).check();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("checkbox", { name: "Dairy", exact: true }).check();
    await page.getByRole("button", { name: "See my recommendation", exact: true }).click();
    await page.getByRole("heading", { name: "We can't make a plan safe for your allergies", exact: true }).waitFor();
    await page.getByRole("link", { name: "Call our dietitian at +234 907 601 0745" }).waitFor();
    assert.equal(await page.getByText("Recommended plan", { exact: true }).count(), 0, "a conflicting plan is never recommended");
    await check(page, "meal plans every plan conflicts");
    reports.push("meal plans: every plan conflicts shows dietitian guidance and no recommendation");
    console.log("PASS mocked browser journey: every plan conflicts");
  }
  assert.ok(payloads.every((p) => !JSON.stringify(p).includes("price")), "browser submits IDs, never pricing authority");
  assert.ok(payloads.every((p) => !("items" in p) || p.orderType === "cart"), "meal-plan orders never send a meal list");
  if (!layoutOnly) assert.equal(analytics().summary.paid_orders, 2);
  if (!layoutOnly) assert.equal(analytics().summary.revenue_kobo, "2300000");
  await page.goto(`${storefront}/payment?status=success&reference=fake`); await page.getByRole("heading", { name: "This payment link isn't valid" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Payment confirmed" }).count(), 0);
  for (const width of [320, 390, 768, 1024, 1440]) {
    console.log(`Checking full route matrix at ${width}px`);
    await page.setViewportSize({ width, height: 900 }); await adminPage.setViewportSize({ width, height: 900 });
    for (const route of ["", "menu", "saved", "meal-plans", "meal-plans/nuede-gain", "checkout?source=meal-plan", "checkout?source=cart", "payment?status=success"]) { await page.goto(`${storefront}/${route}`); await check(page, `storefront ${route || "home"} ${width}`, { axe: width === 320 || width === 1440 }); }
    for (const route of ["dashboard", "menu", "meal-plans", "orders", `orders/${orders[2].order_reference}`, "analytics", "delivery", "testimonials", "feedback", "settings"]) { await adminPage.goto(`${admin}/${route}`); await check(adminPage, `admin ${route} ${width}`, { axe: width === 320 || width === 1440 }); }
  }
  const deletionTarget = orders.at(-1);
  await adminPage.goto(`${admin}/orders/${deletionTarget.order_reference}`);
  await adminPage.getByRole("button", { name: "Delete order", exact: true }).click();
  await adminPage.getByRole("heading", { name: `Permanently delete ${deletionTarget.order_reference}?`, exact: true }).waitFor();
  assert.equal(await adminPage.getByRole("button", { name: "Permanently delete", exact: true }).isDisabled(), true);
  await adminPage.getByLabel(`Type ${deletionTarget.order_reference} to confirm`, { exact: true }).fill(deletionTarget.order_reference);
  await adminPage.getByRole("button", { name: "Permanently delete", exact: true }).click();
  await adminPage.getByText(`${deletionTarget.order_reference} was permanently deleted.`, { exact: true }).waitFor();
  assert.equal(orders.some((order) => order.id === deletionTarget.id), false);
  assert.match(adminPage.url(), /\/orders(?:\?|$)/);
  reports.push("owner exact-reference order deletion and post-delete navigation");
  analyticsFailure = true;
  for (const route of ["dashboard", "analytics"]) {
    await adminPage.goto(`${admin}/${route}`);
    await adminPage.getByRole("heading", { name: route === "dashboard" ? "Dashboard sales metrics are unavailable" : "Unable to load sales analytics" }).waitFor();
    assert.equal(await adminPage.getByText("Revenue", { exact: true }).count(), 0, "failed query never masquerades as zero revenue");
  }
  analyticsFailure = false;
  for (const role of ["editor", "inactive", "nonadmin", "expired"]) {
    persona = role; await adminPage.goto(`${admin}/settings`);
    if (role === "editor") { await adminPage.getByText("Only owners and administrators can change payment methods.").waitFor(); assert.equal(await adminPage.getByRole("button", { name: "Save checkout settings" }).isDisabled(), true); }
    else { await adminPage.getByRole("heading", { name: /inactive|access|Welcome back|not a Nuede administrator/i }).waitFor(); assert.equal(await adminPage.getByRole("button", { name: "Save checkout settings" }).count(), 0); }
  }
  await page.screenshot({ path: path.join(output, "storefront-desktop.png"), fullPage: true });
  assert.deepEqual(exceptions, [], "no uncaught runtime exceptions");
  await writeFile(path.join(output, "browser-report.json"), JSON.stringify({ scope: "mocked UI integration, not live RLS/provider proof", phase: layoutOnly ? "layout" : "full", checks: reports, violations, layoutViolations, exceptions }, null, 2));
  assert.deepEqual(layoutViolations, [], "responsive overflow; see browser-report.json");
  assert.deepEqual(violations, [], "WCAG A/AA violations; see coverage/cycle18/browser-report.json");
  console.log(`PASS ${reports.length} UI checks, phase=${layoutOnly ? "layout diagnostic" : "all five mocked journeys"}, five widths, axe accessibility and error/auth states`);
} finally {
  await writeFile(path.join(output, "browser-report.json"), JSON.stringify({ scope: "mocked UI integration, not live RLS/provider proof", phase: layoutOnly ? "layout" : "full", checks: reports, violations, layoutViolations, exceptions }, null, 2));
  await browser?.close(); for (const server of servers) await server.close();
}
