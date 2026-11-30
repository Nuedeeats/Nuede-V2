// Meal Plan v2, Cycle 11: mocked browser check of the admin visibility work.
// The real admin app runs in Vite against mocked Supabase HTTP (fixture rows
// only); prices are computed in the browser by the shared Cycle 8 engines.
// No hosted data is read or changed. Evidence goes to coverage/meal-plans-cycle11.
/* global document, window */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

import { token, user } from "./cycle18-browser-fixtures.mjs";

process.env.VITE_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY = "meal-plans-cycle11-public-fixture";
const output = path.resolve("coverage/meal-plans-cycle11");
await mkdir(output, { recursive: true });

const uuid = (prefix, number) => `${prefix}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const category = { id: uuid("90", 1), name: "Mains", is_enabled: true };
const disabled = { id: uuid("90", 2), name: "Retired", is_enabled: false };
const P = { oats: uuid("91", 1), yam: uuid("91", 2), chicken: uuid("91", 3), salad: uuid("91", 4), wrap: uuid("91", 5), bowl: uuid("91", 6), soup: uuid("91", 7), nuts: uuid("91", 8) };
const V = { rice: uuid("92", 1), beans: uuid("92", 2) };
const PLAN = { lean: uuid("93", 1), snack: uuid("93", 2), build: uuid("93", 3), draft: uuid("93", 4) };

function meal(id, name, overrides = {}) {
  return {
    id, category_id: category.id, product_type: "standard", name, slug: name.toLowerCase().replaceAll(" ", "-"), description: "", price_kobo: 500_000,
    calories: 600, protein_g: 30, carbohydrates_g: 50, fat_g: 20, image_path: null, status: "available", requires_variant_selection: false,
    default_variant_id: null, sort_order: 0, updated_at: "2026-11-30T08:00:00Z", allergens: [], allergens_confirmed: true, meal_slots: [],
    category, product_variants: [], product_addon_assignments: [], ...overrides,
  };
}
const variant = (id, productId, name, price, allergens, sort) => ({ id, product_id: productId, name, description: "", price_kobo: price, calories: 650, protein_g: 30, carbohydrates_g: 50, fat_g: 20, image_path: null, status: "available", sort_order: sort, updated_at: "2026-11-30T08:00:00Z", allergens, allergens_confirmed: true });
const products = [
  meal(P.oats, "Oat Bowl", { price_kobo: 300_000, calories: 400, allergens: ["dairy"], meal_slots: ["breakfast"] }),
  meal(P.yam, "Yam Porridge", { price_kobo: 350_000, calories: 420, meal_slots: ["breakfast"] }),
  meal(P.chicken, "Creamy Chicken", { price_kobo: 600_000, calories: 650, allergens: ["dairy"], meal_slots: ["lunch"] }),
  meal(P.salad, "Chicken Salad Bowl", { price_kobo: 550_000, calories: 600, meal_slots: ["lunch"] }),
  meal(P.wrap, "Fish Wrap", { price_kobo: 500_000, calories: 600, allergens: ["fish", "gluten"], meal_slots: ["lunch"] }),
  meal(P.bowl, "Build a Bowl", { product_type: "grouped", price_kobo: null, requires_variant_selection: true, default_variant_id: V.rice, meal_slots: ["dinner"], product_variants: [variant(V.rice, P.bowl, "Rice", 450_000, ["egg"], 10), variant(V.beans, P.bowl, "Beans", 400_000, [], 20)] }),
  meal(P.soup, "Pepper Soup", { category_id: disabled.id, category: disabled, price_kobo: 100_000, calories: 650, meal_slots: ["lunch"] }),
  meal(P.nuts, "Nut Mix", { price_kobo: 150_000, calories: 200, allergens: ["peanut", "tree_nut"], meal_slots: ["snack"] }),
];
const byId = new Map(products.map((product) => [product.id, product]));
// The salad has no cost price, so Nuede Build gets cost_missing.
const costs = [
  { id: uuid("94", 1), product_id: P.oats, variant_id: null, cost_kobo: 150_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 2), product_id: P.yam, variant_id: null, cost_kobo: 200_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 3), product_id: P.chicken, variant_id: null, cost_kobo: 300_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 4), product_id: P.wrap, variant_id: null, cost_kobo: 250_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 5), product_id: null, variant_id: V.rice, cost_kobo: 200_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 6), product_id: null, variant_id: V.beans, cost_kobo: 180_000, updated_at: "2026-11-30T08:00:00Z" },
  { id: uuid("94", 7), product_id: P.nuts, variant_id: null, cost_kobo: 50_000, updated_at: "2026-11-30T08:00:00Z" },
];
const pricingSettings = { discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: null, updated_at: "2026-11-30T08:00:00Z" };

let itemNumber = 0;
const item = (day, slot, productId, variantId = null) => ({ id: uuid("95", ++itemNumber), day_number: day, meal_slot: slot, product_id: productId, variant_id: variantId, product: byId.get(productId), variant: variantId ? byId.get(productId).product_variants.find(({ id }) => id === variantId) : null });
const planBase = { tagline: "", description: "Fixture plan", image_path: null, goal_keys: [], status: "hidden", updated_at: "2026-11-30T08:00:00Z" };
const mealPlans = [
  { ...planBase, id: PLAN.lean, slug: "nuede-lean", name: "Nuede Lean", duration_days: 2, included_slots: ["breakfast", "lunch", "dinner"], goal_keys: ["lose_weight"], status: "available", sort_order: 10, meal_plan_items: [item(1, "breakfast", P.oats), item(1, "lunch", P.chicken), item(1, "dinner", P.bowl, V.rice), item(2, "breakfast", P.oats), item(2, "lunch", P.chicken), item(2, "dinner", P.bowl, V.rice)] },
  { ...planBase, id: PLAN.snack, slug: "nuede-snack", name: "Nuede Snack", duration_days: 1, included_slots: ["snack"], sort_order: 20, meal_plan_items: [item(1, "snack", P.nuts)] },
  { ...planBase, id: PLAN.build, slug: "nuede-build", name: "Nuede Build", duration_days: 1, included_slots: ["breakfast", "lunch"], goal_keys: ["build_muscle"], sort_order: 30, meal_plan_items: [item(1, "breakfast", P.yam), item(1, "lunch", P.salad)] },
  { ...planBase, id: PLAN.draft, slug: "nuede-draft", name: "Nuede Draft", duration_days: 2, included_slots: ["breakfast", "lunch", "dinner"], sort_order: 40, meal_plan_items: [item(1, "breakfast", P.oats)] },
];

const orderBase = { customer_phone: "08000000000", customer_email: null, delivery_address: "18 QA Street, Abuja", delivery_landmark: null, delivery_zone_name: "QA central", payment_method: "paystack", payment_status: "paid", fulfilment_status: "confirmed", total_calories: null, total_protein_g: null, total_carbohydrates_g: null, total_fat_g: null, nutrition_completeness: "unavailable", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", customer_goal: "lose_weight", customer_allergies: [], customer_allergies_other: null, allergy_acknowledged: false, meal_plan_meals_total_kobo: null, meal_plan_discount_kobo: null, meal_plan_discount_bps_applied: null, meal_plan_cost_total_kobo: null, meal_plan_pricing_flags: [], meal_plan_substitution_count: null, payments: [] };
const line = (n, overrides) => ({ id: uuid("96", n), product_name: "Meal", variant_name: null, unit_base_price_kobo: 0, quantity: 1, line_total_kobo: 0, calories: null, protein_g: null, carbohydrates_g: null, fat_g: null, scheduled_for: "2026-12-07", meal_slot: "lunch", created_at: "2026-12-01T10:00:00Z", replaced_product_id: null, replaced_variant_id: null, replaced_product_name: null, replaced_variant_name: null, substitution_allergens: [], order_item_addons: [], ...overrides });
const orders = [
  { ...orderBase, id: uuid("97", 1), order_reference: "NUE-C11-SWAPS", order_type: "meal_plan", customer_name: "Swaps customer", meal_plan_id: PLAN.lean, meal_plan_name: "Nuede Lean", meal_plan_start_date: "2026-12-07", meal_plan_end_date: "2026-12-07", customer_allergies: ["dairy"], subtotal_kobo: 1_170_000, delivery_fee_kobo: 200_000, total_kobo: 1_370_000, meal_plan_meals_total_kobo: 1_300_000, meal_plan_discount_kobo: 130_000, meal_plan_discount_bps_applied: 1000, meal_plan_cost_total_kobo: 600_000, meal_plan_pricing_flags: [], meal_plan_substitution_count: 2, order_items: [
    line(1, { product_name: "Yam Porridge", meal_slot: "breakfast", unit_base_price_kobo: 350_000, line_total_kobo: 350_000, replaced_product_id: P.oats, replaced_product_name: "Oat Bowl", substitution_allergens: ["dairy"] }),
    line(2, { product_name: "Chicken Salad Bowl", meal_slot: "lunch", unit_base_price_kobo: 550_000, line_total_kobo: 550_000, replaced_product_id: P.chicken, replaced_product_name: "Creamy Chicken", substitution_allergens: ["dairy"] }),
    line(3, { product_name: "Build a Bowl", variant_name: "Beans", meal_slot: "dinner", unit_base_price_kobo: 400_000, line_total_kobo: 400_000 }),
  ] },
  { ...orderBase, id: uuid("97", 2), order_reference: "NUE-C11-LEGACY", order_type: "meal_plan", customer_name: "Legacy customer", meal_plan_id: PLAN.lean, meal_plan_name: "Nuede Lean", meal_plan_start_date: "2026-12-07", meal_plan_end_date: "2026-12-07", subtotal_kobo: 2_500_000, delivery_fee_kobo: 200_000, total_kobo: 2_700_000, order_items: [line(4, { product_name: "Oat Bowl", meal_slot: "breakfast", unit_base_price_kobo: 2_500_000, line_total_kobo: 2_500_000 })] },
  { ...orderBase, id: uuid("97", 3), order_reference: "NUE-C11-CART", order_type: "cart", customer_name: "Cart customer", meal_plan_id: null, meal_plan_name: null, meal_plan_start_date: null, meal_plan_end_date: null, customer_goal: null, subtotal_kobo: 500_000, delivery_fee_kobo: 100_000, total_kobo: 600_000, order_items: [line(5, { product_name: "Fish Wrap", scheduled_for: null, meal_slot: null, unit_base_price_kobo: 500_000, line_total_kobo: 500_000 })] },
];
const analytics = {
  range: { from: "2026-11-01", to: "2026-11-30", timezone: "Africa/Lagos" },
  summary: { revenue_kobo: "4670000", paid_orders: 3, average_order_value_kobo: "1556667", items_sold: 5 },
  daily_sales: [{ date: "2026-11-30", revenue_kobo: "4670000", paid_orders: 3, items_sold: 5 }],
  product_sales: [], variant_sales: [], addon_sales: [],
  delivery_zone_sales: [{ delivery_zone_id: uuid("98", 1), delivery_zone_name: "QA central", paid_orders: 3, revenue_kobo: "4670000", delivery_fee_kobo: "500000" }],
  payment_method_sales: [{ payment_method: "paystack", paid_orders: 3, revenue_kobo: "4670000", revenue_share_percent: 100 }],
  order_activity: { total_orders: 3, cancelled_orders: 0, failed_payments: 0 },
  order_type_sales: [{ order_type: "cart", paid_orders: 1, revenue_kobo: "600000" }, { order_type: "meal_plan", paid_orders: 2, revenue_kobo: "4070000" }],
  // One v2 order (with swaps) and one pre-v2 order, as the Cycle 11 RPC returns them.
  meal_plan_sales: [{ meal_plan_id: PLAN.lean, meal_plan_name: "Nuede Lean", paid_orders: 2, revenue_kobo: "4070000", meals_total_kobo: "1300000", discount_kobo: "130000", orders_with_swaps: 1 }],
};

const exceptions = [];
const unexpected = [];
const axeViolations = [];
const results = [];
let server;
let browser;

async function mock(route) {
  const request = route.request();
  const url = new URL(request.url());
  const name = url.pathname.split("/").at(-1);
  const respond = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data), headers: { "access-control-allow-origin": "*", "content-range": "0-0/0" } });
  if (request.method() === "OPTIONS") return respond({});
  if (request.method() !== "GET" && !["token", "logout"].includes(name) && !url.pathname.includes("/rpc/")) {
    unexpected.push(`${request.method()} ${url.pathname}`);
    return respond({ message: "read-only fixture" }, 405);
  }
  const eq = (key) => url.searchParams.get(key)?.replace(/^eq\./, "");
  if (name === "token") return respond({ access_token: token, refresh_token: "qa-refresh", token_type: "bearer", expires_in: 3600, user });
  if (name === "user") return respond(user);
  if (name === "logout") return respond({});
  if (name === "admin_users") return respond({ ...user, display_name: "QA owner", role: "owner", is_active: true });
  if (name === "products") return respond(products);
  if (name === "categories") return respond([category, disabled]);
  if (name === "product_addons") return respond([]);
  if (name === "meal_costs") return respond(costs);
  if (name === "meal_plan_pricing_settings") return respond(pricingSettings);
  if (name === "meal_plans") return respond(eq("id") ? mealPlans.find((plan) => plan.id === eq("id")) : mealPlans);
  if (name === "list_admin_orders") return respond(orders.map((order) => ({ id: order.id, order_reference: order.order_reference, customer_name: order.customer_name, customer_phone: order.customer_phone, total_kobo: order.total_kobo, payment_status: order.payment_status, payment_method: order.payment_method, fulfilment_status: order.fulfilment_status, order_type: order.order_type, created_at: order.created_at, updated_at: order.updated_at, provider_reference: null, meal_plan_name: order.meal_plan_name, has_allergies: order.customer_allergies.length > 0, meal_plan_substitution_count: order.meal_plan_substitution_count, total_count: orders.length })));
  if (name === "orders") return respond(orders.find((order) => order.order_reference === eq("order_reference")) || null);
  if (name === "get_admin_sales_analytics") return respond(analytics);
  unexpected.push(`${request.method()} ${url.pathname}`);
  return respond({ message: "unexpected fixture request" }, 500);
}

async function noHorizontalScroll(page, label) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(fits, `${label}: no horizontal scroll`);
}

async function axe(page, label, include) {
  const builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]);
  for (const selector of include) builder.include(selector);
  const result = await builder.analyze();
  for (const violation of result.violations) axeViolations.push({ label, id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) });
}

async function step(label, run) {
  await run();
  results.push(label);
  console.log(`PASS ${label}`);
}

try {
  server = await createServer({ root: path.resolve("apps/admin"), server: { host: "127.0.0.1", port: 5386, strictPort: true }, logLevel: "error" });
  await server.listen();
  const admin = "http://127.0.0.1:5386";
  browser = await chromium.launch({ headless: true, channel: process.env.NUEDE_BROWSER_CHANNEL || "msedge" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(15000);
  await context.route("http://127.0.0.1:54321/**", async (route) => { try { await mock(route); } catch (error) { exceptions.push(error.message); await route.fulfill({ status: 500, body: "{}" }); } });
  await context.routeWebSocket("**/realtime/**", (socket) => socket.close());
  const page = await context.newPage();
  page.on("pageerror", (error) => exceptions.push(error.message));

  await page.goto(`${admin}/meal-plans`);
  await page.getByLabel("Email address", { exact: false }).fill(user.email);
  await page.getByLabel("Password", { exact: false }).fill("QA-browser-only-123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Meal Plans", exact: true }).waitFor();
  if (!page.url().endsWith("/meal-plans")) await page.goto(`${admin}/meal-plans`);

  await step("meal plans: attention summary and calculated prices (no fixed price)", async () => {
    await expect(page.getByRole("status").filter({ hasText: "2 of 4 plans need attention" })).toBeVisible();
    const lean = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Nuede Lean", exact: true }) });
    const leanPricing = lean.getByRole("region", { name: "Plan pricing (no allergies)" });
    await expect(leanPricing).toContainText("₦27,000");
    await expect(leanPricing).toContainText("−₦2,700 (10%)");
    await expect(leanPricing).toContainText("₦24,300");
    await expect(leanPricing).toContainText("₦13,000");
    await expect(leanPricing).toContainText("46.5%");
    await expect(leanPricing).toContainText("Cost and margin are visible to admins only.");
    await expect(page.getByText("No price set")).toHaveCount(0);
    const build = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Nuede Build", exact: true }) });
    await expect(build).toContainText("1 meal has no cost price, so this plan gets no discount.");
    await expect(build).toContainText("Unknown (missing cost price)");
    const draft = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Nuede Draft", exact: true }) });
    await expect(draft).toContainText("Fill every meal to see this plan's price: 1 of 6 filled.");
    await page.screenshot({ path: path.join(output, "meal-plans-pricing.png"), fullPage: true });
    await axe(page, "meal plans page", ["main"]);
  });

  await step("details dialog has no price field and explains the calculated price", async () => {
    const lean = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Nuede Lean", exact: true }) });
    await lean.getByRole("button", { name: "Edit details" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Nuede Lean details" });
    await expect(dialog).toContainText("price is calculated from its meals' prices and your meal plan pricing settings");
    await expect(dialog.getByLabel("Plan price (NGN)")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  await step("coverage matrix: swaps, unresolved slots and text labels", async () => {
    const matrix = page.getByRole("region", { name: "Allergen coverage table" });
    await expect(matrix.getByRole("button", { name: "Nuede Lean, Dairy: 4 swaps. Open the allergy check." })).toHaveText("4 swaps");
    await expect(matrix.getByRole("button", { name: "Nuede Lean, Eggs: 2 swaps. Open the allergy check." })).toBeVisible();
    await expect(matrix.getByRole("button", { name: "Nuede Snack, Groundnuts / peanuts: 1 slot can't be made safe. Open the allergy check." })).toHaveText("✗ 1 slot can't be made safe");
    await expect(matrix.getByRole("button", { name: "Nuede Lean, Fish: no swaps needed. Open the allergy check." })).toHaveText("✓ no swaps");
    await expect(page.getByText("usually mean no meal tagged for that slot is free of that allergen")).toBeVisible();
    await axe(page, "coverage matrix", ["[aria-labelledby='allergen-coverage-heading']"]);
  });

  await step("allergy check dialog from a matrix cell: swapped schedule and price after swaps", async () => {
    await page.getByRole("button", { name: "Nuede Lean, Dairy: 4 swaps. Open the allergy check." }).click();
    const dialog = page.getByRole("dialog", { name: "Allergy check: Nuede Lean" });
    await expect(dialog.getByRole("checkbox", { name: "Dairy", exact: true })).toBeChecked();
    await expect(dialog.getByText("4 meals swapped. Every slot is safe.")).toBeVisible();
    await expect(dialog.getByText("Swapped", { exact: true })).toHaveCount(4);
    await expect(dialog.getByText("Replaces Creamy Chicken · contains dairy")).toHaveCount(2);
    await expect(dialog.getByText("Pepper Soup")).toHaveCount(0);
    // Yam ×2 (₦7,000) + Salad (₦5,500) + Fish Wrap (₦5,000) + Rice bowl ×2 (₦9,000) = ₦26,500.
    // The swapped-in salad has no cost price, so with a margin rule set the
    // dairy plan gets no discount (A7), exactly as the server would charge.
    await expect(dialog).toContainText("₦26,500");
    await expect(dialog.getByLabel("Pricing warnings")).toContainText("1 meal has no cost price, so this plan gets no discount.");
    await dialog.getByRole("checkbox", { name: "Fish", exact: true }).check();
    await expect(dialog).toContainText("Every slot is safe.");
    await page.screenshot({ path: path.join(output, "allergy-check-dairy.png") });
    await axe(page, "allergy check dialog", ["dialog[open]"]);
    await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
    await page.getByRole("button", { name: "Nuede Snack, Groundnuts / peanuts: 1 slot can't be made safe. Open the allergy check." }).click();
    const snack = page.getByRole("dialog", { name: "Allergy check: Nuede Snack" });
    await expect(snack.getByText("1 slot can't be made safe. Customers with these allergies can't order this plan.")).toBeVisible();
    await expect(snack.getByText("Can't be made safe: contains groundnuts / peanuts")).toBeVisible();
    await snack.getByRole("button", { name: "Close", exact: true }).first().click();
  });

  await step("meal plans page fits a 390 px screen", async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    await noHorizontalScroll(page, "meal plans 390");
    await page.screenshot({ path: path.join(output, "meal-plans-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await step("the cost-missing warning links to the Menu's No cost price filter", async () => {
    await page.getByRole("link", { name: "Show meals with no cost price" }).click();
    await page.getByRole("heading", { name: "Menu", exact: true }).waitFor();
    assert.match(page.url(), /\/menu\?gaps=no_cost$/);
    await expect(page.getByLabel("Data gaps")).toHaveValue("no_cost");
    await expect(page.getByText("Chicken Salad Bowl").first()).toBeVisible();
    await expect(page.getByText("Oat Bowl")).toHaveCount(0);
  });

  await step("orders list: Allergy swaps badge only on the swapped plan order", async () => {
    await page.goto(`${admin}/orders`);
    await page.getByRole("heading", { name: "Orders", exact: true }).waitFor();
    const table = page.getByRole("table");
    await expect(table.getByRole("row").filter({ hasText: "NUE-C11-SWAPS" }).getByText("Allergy swaps")).toBeVisible();
    await expect(table.getByText("Allergy swaps")).toHaveCount(1);
  });

  await step("order detail: kitchen swap lines and internal price block", async () => {
    await page.goto(`${admin}/orders/NUE-C11-SWAPS`);
    await page.getByRole("heading", { name: "NUE-C11-SWAPS", exact: true }).waitFor();
    await expect(page.getByText("2 meals were swapped for the customer's allergies.", { exact: false })).toBeVisible();
    await expect(page.getByText("Swapped from Creamy Chicken · Dairy")).toHaveCount(2);
    await expect(page.getByText("Swapped from Oat Bowl · Dairy")).toHaveCount(2);
    const price = page.locator("section").filter({ has: page.getByRole("heading", { name: "Meal plan price" }) });
    await expect(price).toContainText("₦13,000");
    await expect(price).toContainText("−₦1,300 (10%)");
    await expect(price).toContainText("₦11,700");
    await expect(price).toContainText("₦13,700");
    await expect(price).toContainText("Internal: never shown to customers");
    await expect(price).toContainText("₦6,000");
    await expect(price).toContainText("48.71%");
    await expect(price).toContainText("No pricing flags.");
    await page.screenshot({ path: path.join(output, "order-detail-swaps.png"), fullPage: true });
    await axe(page, "order detail", ["main"]);
    await page.setViewportSize({ width: 390, height: 900 });
    await noHorizontalScroll(page, "order detail 390");
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await step("legacy plan and cart orders render without the new blocks", async () => {
    await page.goto(`${admin}/orders/NUE-C11-LEGACY`);
    await page.getByRole("heading", { name: "NUE-C11-LEGACY", exact: true }).waitFor();
    await expect(page.getByRole("heading", { name: "Meal plan", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Meal plan price" })).toHaveCount(0);
    await expect(page.getByText(/Swapped from/)).toHaveCount(0);
    await page.goto(`${admin}/orders/NUE-C11-CART`);
    await page.getByRole("heading", { name: "NUE-C11-CART", exact: true }).waitFor();
    await expect(page.getByRole("heading", { name: "Meal plan price" })).toHaveCount(0);
  });

  await step("analytics: Meal plan discounts given next to the meal-plan sales", async () => {
    await page.goto(`${admin}/analytics`);
    await page.getByRole("heading", { name: "Meal plan sales" }).waitFor();
    const figures = page.getByLabel("Meal plan discounts");
    await expect(figures).toContainText("Meal plan discounts given");
    await expect(figures).toContainText("₦1,300");
    await expect(figures).toContainText("From ₦13,000 of meals at full price");
    await expect(figures).toContainText("Orders with allergy swaps");
    const table = page.getByRole("region", { name: "Meal plan sales table" });
    await expect(table).toContainText("Discount given");
    await expect(table).toContainText("Orders with swaps");
    await page.screenshot({ path: path.join(output, "analytics-discounts.png"), fullPage: true });
  });

  assert.deepEqual(unexpected, [], "no unexpected or write requests");
  assert.deepEqual(exceptions, [], "no page errors");
  const seriousAxe = axeViolations.filter(({ impact }) => impact === "serious" || impact === "critical");
  await writeFile(path.join(output, "results.json"), JSON.stringify({ passed: results, axeViolations }, null, 2));
  console.log(`axe: ${axeViolations.length} violation(s), ${seriousAxe.length} serious or critical (details in coverage/meal-plans-cycle11/results.json)`);
  console.log(`PASS ${results.length}/${results.length} Cycle 11 admin browser checks`);
} finally {
  await browser?.close();
  await server?.close();
}
