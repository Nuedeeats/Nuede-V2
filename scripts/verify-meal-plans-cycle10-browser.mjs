// Meal Plan v2, Cycle 10: mocked browser check of the storefront meal-plan
// journey. The real storefront runs in Vite against mocked Supabase HTTP; the
// quote endpoint is answered by the real server quote code
// (supabase/functions/_shared/order/mealPlanQuote.js) on fixture rows. No
// hosted data is read or changed.
/* global document, window */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

import { checkoutSubmissionSchema } from "../packages/validation/src/checkout.js";
import { mealPlanQuoteRequestSchema } from "../packages/validation/src/mealPlanQuote.js";
import { buildMealPlanQuoteContext, quoteMealPlan, toPublicQuote } from "../supabase/functions/_shared/order/mealPlanQuote.js";

process.env.VITE_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY = "meal-plans-cycle10-public-fixture";
const output = path.resolve("coverage/meal-plans-cycle10");
await mkdir(output, { recursive: true });

const uuid = (prefix, number) => `${prefix}000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const PLAN = uuid("80", 1);
const P = { oats: uuid("81", 1), yam: uuid("81", 2), creamy: uuid("81", 3), salad: uuid("81", 4), bowl: uuid("81", 5), fishWrap: uuid("81", 6) };
const V = { rice: uuid("82", 1), beans: uuid("82", 2) };
const ZONE = uuid("83", 1);
const meals = [
  { id: P.oats, name: "Oat Bowl", type: "standard", price: 600_000, calories: 400, allergens: ["dairy"], slots: ["breakfast"], sort: 0 },
  { id: P.yam, name: "Yam Porridge", type: "standard", price: 550_000, calories: 420, allergens: [], slots: ["breakfast"], sort: 1 },
  { id: P.creamy, name: "Creamy Chicken", type: "standard", price: 1_200_000, calories: 700, allergens: ["dairy"], slots: ["lunch"], sort: 2 },
  { id: P.salad, name: "Chicken Salad Bowl", type: "standard", price: 1_100_000, calories: 650, allergens: ["sesame"], slots: ["lunch"], sort: 3 },
  { id: P.fishWrap, name: "Fish Wrap", type: "standard", price: 1_050_000, calories: 560, allergens: ["fish", "gluten"], slots: ["lunch"], sort: 4 },
  {
    id: P.bowl, name: "Build a Bowl", type: "grouped", price: null, calories: null, allergens: [], slots: ["lunch"], sort: 5, defaultVariantId: V.rice,
    variants: [
      { id: V.rice, name: "Rice", price: 900_000, calories: 650, allergens: ["egg"], sort: 0 },
      { id: V.beans, name: "Beans", price: 850_000, calories: 600, allergens: ["soy"], sort: 1 },
    ],
  },
];
const planItems = [
  { day_number: 1, meal_slot: "breakfast", product_id: P.oats, variant_id: null },
  { day_number: 1, meal_slot: "lunch", product_id: P.creamy, variant_id: null },
  { day_number: 2, meal_slot: "breakfast", product_id: P.yam, variant_id: null },
  { day_number: 2, meal_slot: "lunch", product_id: P.bowl, variant_id: V.rice },
];
const category = { id: uuid("84", 1), name: "Mains", slug: "mains", is_enabled: true, sort_order: 0 };
const settings = { discount_bps: 1000, min_margin_bps: 2000, min_price_per_meal_kobo: null };

/** Public menu rows (what guests may read). */
function productRows() {
  return meals.map((meal) => ({
    id: meal.id, category_id: category.id, product_type: meal.type, name: meal.name, slug: meal.name.toLowerCase().replaceAll(" ", "-"), description: `${meal.name} fixture.`,
    price_kobo: meal.price, calories: meal.calories, protein_g: "30.00", carbohydrates_g: "40.00", fat_g: "10.00", image_path: null, status: "available",
    requires_variant_selection: meal.type === "grouped", default_variant_id: meal.defaultVariantId ?? null, sort_order: meal.sort, updated_at: "2026-11-30T08:00:00Z",
    allergens: meal.allergens, allergens_confirmed: true, meal_slots: meal.slots, category,
    product_variants: (meal.variants ?? []).map((variant) => ({
      id: variant.id, product_id: meal.id, name: variant.name, description: "", price_kobo: variant.price, calories: variant.calories, protein_g: "30.00",
      carbohydrates_g: "40.00", fat_g: "10.00", image_path: null, status: "available", sort_order: variant.sort, updated_at: "2026-11-30T08:00:00Z",
      allergens: variant.allergens, allergens_confirmed: true,
    })),
    product_addon_assignments: [],
  }));
}

const planRow = {
  id: PLAN, slug: "nuede-lean", name: "Nuede Lean", tagline: "Lighter days, steady energy.", description: "A two-day fixture plan.", image_path: null,
  duration_days: 2, included_slots: ["breakfast", "lunch"], goal_keys: ["lose_weight"], status: "available", sort_order: 1,
  meal_plan_items: planItems.map((item, index) => ({ id: uuid("85", index + 1), ...item })),
};

/** Runs the real server quote code on the current fixture rows. Costs are server-only. */
function serverQuote(allergies) {
  const context = buildMealPlanQuoteContext({
    plans: [{ id: PLAN, name: planRow.name, status: "available", duration_days: 2, included_slots: planRow.included_slots }],
    items: planItems.map((item) => ({ meal_plan_id: PLAN, ...item })),
    products: meals.map((meal) => ({ id: meal.id, name: meal.name, product_type: meal.type, status: "available", price_kobo: meal.price, calories: meal.calories, sort_order: meal.sort, default_variant_id: meal.defaultVariantId ?? null, allergens: meal.allergens, allergens_confirmed: true, meal_slots: meal.slots, category: { is_enabled: true } })),
    variants: meals.flatMap((meal) => (meal.variants ?? []).map((variant) => ({ id: variant.id, product_id: meal.id, name: variant.name, status: "available", price_kobo: variant.price, calories: variant.calories, sort_order: variant.sort, allergens: variant.allergens, allergens_confirmed: true }))),
    // Costs low enough that the 20% margin rule does not cap the 10% discount.
    costs: meals.flatMap((meal) => (meal.variants ? meal.variants.map((variant) => ({ variant_id: variant.id, cost_kobo: 300_000 })) : [{ product_id: meal.id, cost_kobo: 300_000 }])),
    settings,
  });
  return toPublicQuote(quoteMealPlan(context, context.plans.get(PLAN), allergies));
}

const quoteRequests = [];
const orderPayloads = [];
const errors = [];
const checks = [];
let failNextQuote = false;

/** Answers every mocked Supabase request. */
async function mock(route) {
  const request = route.request();
  const url = new URL(request.url());
  const name = url.pathname.split("/").at(-1);
  const respond = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data), headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-range": "0-0/0" } });
  if (request.method() === "OPTIONS") return respond({});
  if (name === "products") return respond(productRows());
  if (name === "categories") return respond([category]);
  if (name === "meal_plans") return respond([planRow]);
  if (name === "product_slug_redirects" || name === "feedback") return respond([]);
  if (name === "delivery_zones") return respond([{ id: ZONE, name: "Wuse", fee_kobo: 150_000, sort_order: 0 }]);
  if (name === "checkout_payment_options") {
    const row = { paystack_enabled: false, whatsapp_enabled: true };
    return respond(/vnd\.pgrst\.object/.test(request.headers().accept ?? "") ? row : [row]);
  }
  if (name === "quote-meal-plan") {
    const body = mealPlanQuoteRequestSchema.parse(request.postDataJSON());
    quoteRequests.push(body);
    if (failNextQuote) { failNextQuote = false; return respond({ error: { code: "ORDER_CREATION_FAILED", message: "Fixture outage" } }, 500); }
    return respond({ quotes: body.mealPlanIds.map((id) => (id === PLAN ? serverQuote(body.allergies) : { id, error: "MEAL_PLAN_NOT_AVAILABLE" })) });
  }
  if (name === "create-whatsapp-order") {
    const contract = checkoutSubmissionSchema.parse(request.postDataJSON());
    orderPayloads.push(contract);
    const fresh = serverQuote(contract.preferences.allergies);
    if (contract.quoteSignature !== fresh.quoteSignature) {
      return respond({ error: { code: "MEAL_PLAN_QUOTE_CHANGED", message: "The meal plan's meals or price changed.", details: [{ path: "quoteSignature", message: "Changed", quote: fresh }] } }, 409);
    }
    const totalKobo = fresh.subtotalKobo + 150_000 * 2;
    return respond({ order: { orderId: uuid("86", 1), orderReference: "NUE-QA-0010", totalKobo, paymentStatus: "unpaid", fulfilmentStatus: "pending", whatsapp: { url: "https://wa.me/2348000000000?text=NUE-QA-0010", message: "Order NUE-QA-0010" } } }, 201);
  }
  throw new Error(`Unexpected fixture request: ${request.method()} ${url.pathname}`);
}

const server = await createServer({ root: path.resolve("apps/storefront"), server: { host: "127.0.0.1", port: 5386, strictPort: true }, logLevel: "error" });
let browser;
try {
  await server.listen();
  const base = "http://127.0.0.1:5386";
  browser = await chromium.launch({ headless: true, channel: process.env.NUEDE_BROWSER_CHANNEL || "msedge" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  await context.route("http://127.0.0.1:54321/**", async (route) => {
    try { await mock(route); } catch (error) { errors.push(error.message); await route.fulfill({ status: 500, contentType: "application/json", body: "{}" }); }
  });
  await context.routeWebSocket("**/realtime/**", (socket) => socket.close());
  await context.route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Mock WhatsApp handoff</h1>" }));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));

  // 1. The list page shows the quoted price, struck-through meals total and saving.
  await page.goto(`${base}/meal-plans`);
  await page.getByRole("link", { name: "Skip and see all plans" }).click();
  const card = page.locator("article").filter({ has: page.getByRole("heading", { name: "Nuede Lean" }) });
  await expect(card).toContainText("₦29,250");
  await expect(card.locator("s")).toContainText("₦32,500");
  await expect(card).toContainText("Save ₦3,250");
  assert.deepEqual(quoteRequests[0], { mealPlanIds: [PLAN], allergies: [] }, "one batch quote with no allergies");
  await page.screenshot({ path: path.join(output, "list-strike-through.png"), fullPage: true });
  checks.push("List page: one no-allergy batch quote; ₦29,250 with ₦32,500 struck through and Save ₦3,250");

  // A failed quote shows "Price unavailable" and a working retry, never an old price.
  failNextQuote = true;
  await page.goto(`${base}/meal-plans`);
  await page.getByRole("link", { name: "Skip and see all plans" }).click();
  failNextQuote = true; // the hook retries once
  await expect(card).toContainText("Price unavailable", { timeout: 15_000 });
  await card.getByRole("button", { name: /Retry/ }).click();
  await expect(card).toContainText("₦29,250");
  checks.push("List page: quote failure shows Price unavailable; Retry recovers");

  // 2. Choosing dairy shows swapped badges and updates the price.
  await page.goto(`${base}/meal-plans/nuede-lean`);
  const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Order this plan" }) });
  await expect(panel).toContainText("₦29,250");
  await page.getByLabel("Dairy", { exact: true }).check();
  const menu = page.locator("section").filter({ has: page.getByRole("heading", { name: "Day-by-day menu" }) });
  await expect(menu.getByText("Swapped", { exact: true })).toHaveCount(2);
  await expect(menu).toContainText("Replaces Creamy Chicken · contains dairy");
  await expect(menu).toContainText("Replaces Oat Bowl · contains dairy");
  await expect(panel).toContainText("₦27,900");
  await expect(panel).toContainText("Meal plan discount (10%)");
  await expect(panel).toContainText("2 meals swapped for your allergies");
  await expect(page.getByRole("status").filter({ hasText: "Plan price ₦27,900" })).toHaveCount(1);
  await expect(page.locator("section").filter({ has: page.getByRole("heading", { name: "Allergens" }) })).toContainText("Your selected allergens (Dairy) have been removed");
  assert.ok(quoteRequests.some((body) => body.allergies.join() === "dairy"), "re-quoted with dairy");
  await page.screenshot({ path: path.join(output, "detail-dairy-swaps.png"), fullPage: true });
  checks.push("Detail page: dairy → two Swapped badges with replacement lines, price ₦27,900 announced politely, allergens after swaps");

  // 3. An unresolvable combination blocks checkout and shows the dietitian.
  for (const label of ["Sesame", "Fish", "Eggs", "Soy"]) await page.getByLabel(label, { exact: true }).check();
  const alert = panel.getByRole("alert");
  await expect(alert).toContainText("We can't make Day 1 lunch");
  await expect(alert).toContainText("+234 907 601 0745");
  await expect(panel.getByRole("button", { name: /Continue to checkout/ })).toBeDisabled();
  await expect(panel).toContainText("You can't order this plan with your selected allergies");
  await expect(menu).toContainText("Can't be made safe");
  await page.screenshot({ path: path.join(output, "detail-unresolvable.png"), fullPage: true });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal scroll at ${width}px`);
  }
  await page.screenshot({ path: path.join(output, "detail-unresolvable-390.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  checks.push("Detail page: dairy+sesame+fish+eggs+soy → blocking alert with the dietitian's number, checkout disabled with the reason; no horizontal scroll at 320/390px");

  // 4. Back to dairy only, continue to checkout, then a stale-quote 409 → reconfirm.
  for (const label of ["Sesame", "Fish", "Eggs", "Soy"]) await page.getByLabel(label, { exact: true }).uncheck();
  await expect(panel).toContainText("₦27,900");
  await panel.getByRole("button", { name: /Continue to checkout/ }).click();
  await page.waitForURL(`${base}/checkout?source=meal-plan`);
  const summary = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your meal plan", level: 2 }) }).last();
  await expect(page.getByRole("heading", { name: "Review your order." })).toBeVisible();
  await expect(page.getByText("2 meals swapped for your allergies. See “Day-by-day meals” in your order summary.")).toBeVisible();
  await expect(summary).toContainText("Meals total");
  await expect(summary).toContainText("₦27,900");
  await page.getByLabel("Full name").fill("Ada Obi");
  await page.getByLabel("Phone number").fill("08030000000");
  await page.getByLabel("Street address").fill("12 Example Street, Abuja");
  await page.getByLabel("Delivery area").selectOption(ZONE);
  await expect(summary).toContainText("₦1,500 × 2 days");
  await expect(summary).toContainText("₦30,900");
  const signatureShown = serverQuote(["dairy"]).quoteSignature;
  // The admin changes a meal price after the customer saw the quote.
  meals.find((meal) => meal.id === P.salad).price = 1_300_000;
  await page.getByRole("button", { name: "Continue on WhatsApp" }).click();
  const changed = page.locator("#checkout-meal-plan-quote-changed");
  await expect(changed).toContainText("Your plan's meals or price changed");
  await expect(changed).toContainText("The plan price is now ₦29,700 (it was ₦27,900)");
  await expect(page.getByRole("button", { name: "Continue on WhatsApp" })).toBeDisabled();
  assert.equal(orderPayloads[0].quoteSignature, signatureShown, "the first order sent the signature the customer saw");
  await page.screenshot({ path: path.join(output, "checkout-quote-changed.png"), fullPage: true });
  await changed.getByRole("button", { name: "Confirm the updated plan" }).click();
  await expect(changed).toHaveCount(0);
  await expect(summary).toContainText("₦29,700");
  await page.getByRole("button", { name: "Continue on WhatsApp" }).click();
  await expect(page.getByText("NUE-QA-0010").first()).toBeVisible();
  assert.equal(orderPayloads.length, 2);
  assert.equal(orderPayloads[1].quoteSignature, serverQuote(["dairy"]).quoteSignature, "the resubmission carries the confirmed fresh signature");
  assert.deepEqual(Object.keys(orderPayloads[1]).sort(), ["customer", "deliveryZoneId", "mealPlanId", "orderType", "paymentMethod", "preferences", "quoteSignature", "startDate"]);
  await page.screenshot({ path: path.join(output, "checkout-order-created.png"), fullPage: true });
  checks.push("Checkout: breakdown + swaps summary + delivery × days; stale-quote 409 shows old/new price, blocks ordering until confirmed, then orders with the fresh signature");

  // No cost, margin or flag data reached the browser.
  const leaked = await page.evaluate(() => JSON.stringify(window.localStorage));
  assert.doesNotMatch(leaked, /cost|margin|flag/i);
  assert.deepEqual(errors, [], `page or fixture errors: ${errors.join("; ")}`);
  await writeFile(path.join(output, "results.json"), JSON.stringify({ checks, quoteRequests: quoteRequests.length, orderPayloads: orderPayloads.length }, null, 2));
  for (const check of checks) console.log(`PASS ${check}`);
} finally {
  await browser?.close();
  await server.close();
}
