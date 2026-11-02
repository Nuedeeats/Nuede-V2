import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { mealPlanPreviews } from "../apps/storefront/src/features/content/config/storefrontContent.js";
import { seoConfig } from "../apps/storefront/src/features/seo/config/seoConfig.js";
import { createSeoMetadata, NOINDEX_PATHS } from "../apps/storefront/src/features/seo/utils/seoMetadata.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");

/** Returns every storefront source file path, relative to the repository root. */
async function walk(relativeDirectory) {
  const entries = await readdir(path.join(repositoryRoot, relativeDirectory), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(relativePath)));
    else files.push(relativePath.replaceAll("\\", "/"));
  }
  return files;
}

/** Returns the source of one exported function, up to the next top-level export. */
function exportedFunction(source, name) {
  const start = source.indexOf(`export function ${name}(`);
  assert.notEqual(start, -1, `${name} is exported`);
  const next = source.indexOf("\nexport function ", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

// Client-approved copy (2 November 2026). These must match the spec verbatim.
const approvedPlans = [
  ["Nuede Lean", "Lose weight or get leaner", "Designed for people who want to lose weight or get leaner through balanced, portion-conscious meals that support their goals without compromising nutrition."],
  ["Nuede Build", "Build muscle", "Designed for people who want to build muscle and support recovery through balanced meals with adequate protein and energy."],
  ["Nuede Gain", "Gain weight", "Designed for people who want to gain weight through nourishing, energy-rich meals that help them increase their calorie intake."],
  ["Nuede Balance", "Maintain my weight", "Designed for people who want to maintain their current weight while enjoying balanced, satisfying meals."],
  ["Nuede Nourish", "Eat better or improve general wellness", "Designed for people who want to eat better, improve their everyday food choices, and maintain a healthier lifestyle without necessarily focusing on weight loss or weight gain."],
];

test("meal plan previews hold the five approved plans verbatim and carry no commerce data", () => {
  assert.deepEqual(mealPlanPreviews.map(({ name, goal, description }) => [name, goal, description]), approvedPlans);
  assert.ok(Object.isFrozen(mealPlanPreviews));
  for (const plan of mealPlanPreviews) {
    assert.deepEqual(Object.keys(plan).sort(), ["description", "goal", "name"]);
    assert.ok(Object.isFrozen(plan));
  }
});

test("/planner redirects to /meal-plans and the planner page is no longer routed", async () => {
  const router = await read("apps/storefront/src/app/router.jsx");
  assert.match(router, /<Route path="planner" element=\{<Navigate replace to="\/meal-plans" \/>\} \/>/);
  assert.doesNotMatch(router, /PlannerPage/);
  assert.match(router, /<Route path="meal-plans" element=\{<MealPlansPage \/>\} \/>/);
});

test("the meal plans page renders all five previews, links to the menu, and offers no ordering", async () => {
  const page = exportedFunction(await read("apps/storefront/src/pages/SeoLandingPages.jsx"), "MealPlansPage");
  assert.match(page, /eyebrow="Meal plans · Coming soon"/);
  assert.match(page, /title="Meal plans built around your goals\."/);
  assert.match(page, /mealPlanPreviews\.map\(/);
  assert.match(page, /\{plan\.name\}/);
  assert.match(page, /\{plan\.goal\}/);
  assert.match(page, /\{plan\.description\}/);
  assert.match(page, /In the meantime/);
  assert.match(page, /to=\{storefrontPaths\.menu\}/);
  assert.doesNotMatch(page, /storefrontPaths\.(planner|checkout)|\/planner|source=meal-plan/);
  // The only action is the menu link: no order/basket buttons, prices, or email capture.
  assert.equal((page.match(/<Button\b/g) || []).length, 1);
  assert.doesNotMatch(page, /<button\b|<form\b|<input\b|onClick/);
  assert.doesNotMatch(page, /Order now|Order plan|basket|add to|buy|price|kobo|formatKobo|email/i);
});

test("meal-plan checkout shows the coming-soon state before any form and cannot submit", async () => {
  const page = await read("apps/storefront/src/pages/CheckoutPage.jsx");
  const comingSoon = page.indexOf('if (source === CHECKOUT_SOURCE.mealPlan) return');
  assert.notEqual(comingSoon, -1);
  assert.ok(comingSoon < page.indexOf("<form"), "coming-soon state returns before the checkout form");
  assert.match(page.slice(comingSoon, page.indexOf("\n", comingSoon)), /<EmptyState title="Meal plans are coming soon"[\s\S]*to=\{storefrontPaths\.mealPlans\}/);
  assert.match(page, /const checkoutAvailable = source === CHECKOUT_SOURCE\.cart;/);
  assert.match(page, /useDeliveryZones\(checkoutAvailable\)/);
  assert.match(page, /useCheckoutSettings\(checkoutAvailable\)/);
  assert.match(page, /if \(!checkoutAvailable \|\| submissionLocked/);
  assert.doesNotMatch(page, /Review meal plan|Return to meal planner|storefrontPaths\.planner/);
});

test("no storefront link, button, or hero slide leads to the retired planner", async () => {
  const retired = new Set(["apps/storefront/src/pages/PlannerPage.jsx"]);
  const files = (await walk("apps/storefront/src")).filter((file) => /\.jsx?$/.test(file) && !file.includes("/features/planner/") && !retired.has(file));
  // Only the route manifest (redirect contract), the router redirect, and the
  // noindex SEO list may still name the old path.
  const allowed = new Set(["apps/storefront/src/app/routePaths.js", "apps/storefront/src/app/router.jsx", "apps/storefront/src/features/seo/utils/seoMetadata.js"]);
  for (const file of files) {
    if (allowed.has(file)) continue;
    const source = await read(file);
    assert.doesNotMatch(source, /storefrontPaths\.planner/, `${file} links to the retired planner`);
    assert.doesNotMatch(source, /["'`]\/planner\b/, `${file} links to /planner`);
  }
  const hero = await read("apps/storefront/src/features/content/components/Hero.jsx");
  assert.match(hero, /title: "Meal plans, made for your goals\."[^\n]*to: storefrontPaths\.mealPlans/);
  assert.match(hero, /secondary: \{ label: "Meal plans", to: storefrontPaths\.mealPlans \}/);
  assert.match(hero, /key=\{item\.id\}/);
  const ids = [...hero.matchAll(/\{ id: "([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, "hero slide keys are unique");
});

test("customer copy no longer describes the custom 2–7 day planner", async () => {
  const sources = await Promise.all([
    "apps/storefront/src/features/content/components/Hero.jsx",
    "apps/storefront/src/features/content/config/storefrontContent.js",
    "apps/storefront/src/pages/HomePage.jsx",
    "apps/storefront/src/pages/SeoLandingPages.jsx",
    "apps/storefront/src/pages/SavedPage.jsx",
    "apps/storefront/src/features/seo/utils/seoMetadata.js",
    "apps/storefront/src/features/seo/config/seoConfig.js",
  ].map(read));
  for (const source of sources) {
    assert.doesNotMatch(source, /2–7|Build (a|your) meal plan|build a practical meal plan|several days together|meal planning|basket or plan|basket and meal plan|Plan ahead/i);
  }
  const home = await read("apps/storefront/src/pages/HomePage.jsx");
  assert.match(home, /title: "Meal plans soon", text: "Five goal-based plans are on the way"/);
  const content = await read("apps/storefront/src/features/content/config/storefrontContent.js");
  assert.match(content, /question: "Do you offer meal plans\?"/);
  assert.doesNotMatch(content, /How does meal planning work\?/);
});

test("SEO metadata describes coming-soon goal-based plans and keeps /planner noindexed", () => {
  for (const pathname of ["/meal-plans", "/about", "/faq"]) {
    const { description } = createSeoMetadata(pathname);
    assert.match(description, /goal-based meal plans/i, pathname);
    assert.match(description, /coming soon/i, pathname);
    assert.doesNotMatch(description, /2–7|build your plan/i, pathname);
  }
  assert.doesNotMatch(createSeoMetadata("/meal-plans").title, /Build/i);
  assert.match(seoConfig.defaultDescription, /discover goal-based meal plans\.$/);
  assert.ok(NOINDEX_PATHS.includes("/planner"));
  assert.equal(createSeoMetadata("/planner").robots, "noindex,follow");
});

test("the build still emits a non-prerendered /planner shell so old links load and redirect", async () => {
  const build = await read("scripts/build-storefront.mjs");
  assert.match(build, /for \(const pathname of \["\/saved", "\/planner", "\/checkout", "\/payment"\]\) await emit\(pathname, \{ prerender: false \}\);/);
});
