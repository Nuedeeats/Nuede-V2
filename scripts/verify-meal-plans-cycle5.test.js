import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkoutSubmissionSchema } from "@nuede/validation/checkout";

import { buildCheckoutSubmission } from "../apps/storefront/src/features/checkout/utils/checkoutModel.js";
import { faqs } from "../apps/storefront/src/features/content/config/storefrontContent.js";
import {
  applyMealPlanSelectionChange,
  clearStoredMealPlanSelection,
  EMPTY_MEAL_PLAN_SELECTION,
  getStoredMealPlanSelection,
  LEGACY_PLANNER_STORAGE_KEY,
  MEAL_PLAN_SELECTION_STORAGE_KEY,
  normalizeMealPlanSelection,
  parseMealPlanSelection,
  removeLegacyPlannerState,
  setStoredMealPlanSelection,
} from "../apps/storefront/src/features/meal-plans/storage/mealPlanSelectionStorage.js";
import {
  allergyDraftFromAnswers,
  answersFromAllergyDraft,
  setDraftNone,
  setDraftOther,
  toggleDraftAllergen,
} from "../apps/storefront/src/features/meal-plans/utils/allergyDraft.js";
import { getMealPlanCheckoutIssues, MEAL_PLAN_ISSUE, selectionPreferences } from "../apps/storefront/src/features/meal-plans/utils/mealPlanCheckout.js";
import {
  formatPlanDateRange,
  getAllergyGuidance,
  hydrateMealPlan,
  hydrateMealPlans,
  isStartDateInRange,
  normalizeMealPlanRow,
  recommendForAnswers,
} from "../apps/storefront/src/features/meal-plans/utils/mealPlanModel.js";
import { createCatalogInvalidator } from "../apps/storefront/src/features/menu/utils/catalogInvalidation.js";
import { normalizeMenuProduct } from "../apps/storefront/src/features/menu/utils/menuModel.js";
import { mealPlanSchema } from "../apps/storefront/src/features/seo/schema/structuredData.js";
import { createSitemap } from "../apps/storefront/src/features/seo/utils/seoAssets.js";
import { createSeoMetadata, isIndexableMealPlan, NOINDEX_PATHS } from "../apps/storefront/src/features/seo/utils/seoMetadata.js";

// Fixed meal plans, Cycle 5: storefront quiz, plan pages, checkout and cleanup.

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(repositoryRoot, relativePath), "utf8");
const exists = (relativePath) => access(path.join(repositoryRoot, relativePath)).then(() => true, () => false);

const IDS = {
  lean: "70000000-0000-4000-8000-000000000001",
  build: "70000000-0000-4000-8000-000000000002",
  rice: "71000000-0000-4000-8000-000000000001",
  eggs: "71000000-0000-4000-8000-000000000002",
  bowl: "71000000-0000-4000-8000-000000000003",
  bowlFish: "72000000-0000-4000-8000-000000000001",
  bowlChicken: "72000000-0000-4000-8000-000000000002",
};
const RANGE = Object.freeze({ today: "2026-12-01", min: "2026-12-02", max: "2026-12-31" });

/** Builds a normalized public menu product from a raw row. */
function product(overrides) {
  return normalizeMenuProduct({
    product_type: "standard", status: "available", price_kobo: 250000, calories: 500, protein_g: 30, carbohydrates_g: 50, fat_g: 10,
    sort_order: 1, allergens: [], allergens_confirmed: true, product_variants: [], category: { name: "Mains" },
    ...overrides,
  });
}

/** Returns the public menu used by most tests. */
function menu() {
  return [
    product({ id: IDS.rice, name: "Jollof rice", allergens: [] }),
    product({ id: IDS.eggs, name: "Egg wrap", allergens: ["gluten", "egg"], calories: 300, protein_g: 20 }),
    product({
      id: IDS.bowl, name: "Protein bowl", product_type: "grouped", price_kobo: null, requires_variant_selection: true, allergens: ["soy"],
      product_variants: [
        { id: IDS.bowlFish, product_id: IDS.bowl, name: "Fish", status: "available", price_kobo: 300000, calories: 600, protein_g: 45, carbohydrates_g: 40, fat_g: 20, sort_order: 1, allergens: ["fish"], allergens_confirmed: true },
        { id: IDS.bowlChicken, product_id: IDS.bowl, name: "Chicken", status: "sold_out", price_kobo: 300000, calories: 650, protein_g: 50, carbohydrates_g: 40, fat_g: 22, sort_order: 2, allergens: [], allergens_confirmed: true },
      ],
    }),
  ];
}

/** Builds a raw public meal_plans row with embedded items. */
function planRow(overrides = {}) {
  return {
    id: IDS.lean, slug: "nuede-lean", name: "Nuede Lean", tagline: "Lighter days", description: "Designed for people who want to lose weight.",
    image_path: null, price_kobo: 2000000, duration_days: 2, included_slots: ["lunch", "breakfast"], goal_keys: ["lose_weight"], status: "available", sort_order: 10,
    meal_plan_items: [
      { id: "i4", day_number: 2, meal_slot: "lunch", product_id: IDS.rice, variant_id: null },
      { id: "i1", day_number: 1, meal_slot: "breakfast", product_id: IDS.eggs, variant_id: null },
      { id: "i2", day_number: 1, meal_slot: "lunch", product_id: IDS.bowl, variant_id: IDS.bowlFish },
      { id: "i3", day_number: 2, meal_slot: "breakfast", product_id: IDS.rice, variant_id: null },
    ],
    ...overrides,
  };
}

/** Returns a hydrated plan from a raw row and the default menu. */
const hydrated = (overrides, products = menu()) => hydrateMealPlan(normalizeMealPlanRow(planRow(overrides)), products);

/** Returns a minimal in-memory Storage. */
function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    has: (key) => values.has(key),
  };
}

// Meal Plan v2 (Cycle 10): selections are version 2 and carry the confirmed
// quote signature; version 1 selections are migrated (see Cycle 10 tests).
const validSelection = Object.freeze({
  version: 2, mealPlanId: IDS.lean, startDate: "2026-12-03", goal: "lose_weight", allergies: ["egg"], otherAllergies: "", allergyAcknowledged: true, quoteSignature: null,
});

test("selection storage keeps only valid, versioned selections under the agreed key", () => {
  assert.equal(MEAL_PLAN_SELECTION_STORAGE_KEY, "nuede:v2:meal-plan-selection");
  assert.deepEqual({ ...normalizeMealPlanSelection(validSelection), allergies: [...normalizeMealPlanSelection(validSelection).allergies] }, validSelection);
  for (const invalid of [
    null, "text", { ...validSelection, version: 3 }, { ...validSelection, mealPlanId: "nope" }, { ...validSelection, startDate: "2026-02-30" },
    { ...validSelection, allergies: ["egg", "egg"] }, { ...validSelection, allergies: ["mustard"] }, { ...validSelection, goal: "bulk" },
    { ...validSelection, otherAllergies: "x".repeat(301) }, { ...validSelection, priceKobo: 1 }, { ...validSelection, days: [] },
  ]) {
    assert.equal(normalizeMealPlanSelection(invalid), EMPTY_MEAL_PLAN_SELECTION, JSON.stringify(invalid)?.slice(0, 60));
  }
  assert.equal(parseMealPlanSelection("{broken"), EMPTY_MEAL_PLAN_SELECTION);
  const storage = memoryStorage();
  assert.equal(setStoredMealPlanSelection(validSelection, storage), true);
  assert.equal(getStoredMealPlanSelection(storage).mealPlanId, IDS.lean);
  assert.equal(clearStoredMealPlanSelection(storage), true);
  assert.equal(getStoredMealPlanSelection(storage), EMPTY_MEAL_PLAN_SELECTION);
  assert.equal(getStoredMealPlanSelection(null), EMPTY_MEAL_PLAN_SELECTION);
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  assert.equal(getStoredMealPlanSelection(throwing), EMPTY_MEAL_PLAN_SELECTION);
  assert.equal(setStoredMealPlanSelection(validSelection, throwing), false);
});

test("the retired planner's storage key is removed on first load", async () => {
  const storage = memoryStorage({ [LEGACY_PLANNER_STORAGE_KEY]: "{\"version\":1}" });
  assert.equal(LEGACY_PLANNER_STORAGE_KEY, "nuede:v2:meal-plan");
  assert.equal(removeLegacyPlannerState(storage), true);
  assert.equal(storage.has(LEGACY_PLANNER_STORAGE_KEY), false);
  const hook = await read("apps/storefront/src/features/meal-plans/hooks/useMealPlanSelection.js");
  assert.match(hook, /useEffect\(\(\) => \{\s*removeLegacyPlannerState\(\);/);
  assert.match(hook, /event\.key !== MEAL_PLAN_SELECTION_STORAGE_KEY/);
  assert.match(hook, /addEventListener\("storage"/);
});

test("the allergy acknowledgement resets whenever the plan or allergy answers change", () => {
  const current = normalizeMealPlanSelection(validSelection);
  assert.equal(applyMealPlanSelectionChange(current, { mealPlanId: IDS.build }).allergyAcknowledged, false);
  assert.equal(applyMealPlanSelectionChange(current, { allergies: ["egg", "dairy"] }).allergyAcknowledged, false);
  assert.equal(applyMealPlanSelectionChange(current, { otherAllergies: "mustard" }).allergyAcknowledged, false);
  // Same answers in a different order, a date change or the goal leave it alone.
  assert.equal(applyMealPlanSelectionChange({ ...current, allergies: ["dairy", "egg"] }, { allergies: ["egg", "dairy"] }).allergyAcknowledged, true);
  assert.equal(applyMealPlanSelectionChange(current, { startDate: "2026-12-10" }).allergyAcknowledged, true);
  assert.equal(applyMealPlanSelectionChange(current, { goal: "build_muscle" }).allergyAcknowledged, true);
  assert.equal(applyMealPlanSelectionChange(current, { otherAllergies: "  " }).otherAllergies, "");
  // Choosing a plan and ticking the box for it in one step is recorded.
  assert.equal(applyMealPlanSelectionChange(current, { mealPlanId: IDS.build, allergyAcknowledged: true }).allergyAcknowledged, true);
  // An invalid change never wipes good answers.
  assert.equal(applyMealPlanSelectionChange(current, { allergies: ["mustard"] }), current);
});

test("the allergy form helpers implement No allergies and Other allergies", () => {
  let draft = allergyDraftFromAnswers({ allergies: ["egg", "dairy"], otherAllergies: "" }, true);
  assert.deepEqual(draft.allergies, ["dairy", "egg"]);
  assert.equal(draft.none, false);
  draft = setDraftOther(draft, true);
  draft = { ...draft, otherAllergies: " mustard " };
  assert.deepEqual(answersFromAllergyDraft(draft), { allergies: ["dairy", "egg"], otherAllergies: "mustard" });
  draft = setDraftNone(draft, true);
  assert.deepEqual(answersFromAllergyDraft(draft), { allergies: [], otherAllergies: "" });
  assert.equal(draft.none, true);
  draft = toggleDraftAllergen(draft, "fish", true);
  assert.equal(draft.none, false);
  assert.deepEqual(answersFromAllergyDraft(setDraftOther({ ...draft, otherSelected: true, otherAllergies: "kiwi" }, false)), { allergies: ["fish"], otherAllergies: "" });
  assert.equal(allergyDraftFromAnswers({ allergies: [], otherAllergies: "" }, false).none, false, "unanswered is not 'No allergies'");
  assert.equal(allergyDraftFromAnswers({ allergies: [], otherAllergies: "" }, true).none, true);
});

test("the menu model carries product and option allergens for the plan join", () => {
  const [, eggs, bowl] = menu();
  assert.deepEqual(eggs.allergens, ["egg", "gluten"], "canonical allergen order");
  assert.equal(eggs.allergensConfirmed, true);
  assert.deepEqual(bowl.variants[0].allergens, ["fish"]);
  assert.equal(product({ id: IDS.rice, name: "x", allergens: ["egg", "unknown"], allergens_confirmed: null }).allergensConfirmed, false);
  assert.deepEqual(product({ id: IDS.rice, name: "x", allergens: ["egg", "unknown", "egg"] }).allergens, ["egg"]);
});

test("plans normalize in slot order and derive allergens, nutrition and orderability from the live menu", () => {
  const normalized = normalizeMealPlanRow(planRow());
  assert.deepEqual(normalized.includedSlots, ["breakfast", "lunch"]);
  assert.deepEqual(normalized.items.map((item) => `${item.dayNumber}:${item.mealSlot}`), ["1:breakfast", "1:lunch", "2:breakfast", "2:lunch"]);
  assert.equal("priceKobo" in normalized, false, "Meal Plan v2: the deprecated fixed price is never read");
  const plan = hydrated();
  // Product allergens plus the named option's allergens (Cycle 2 definition).
  assert.deepEqual([...plan.allergens], ["egg", "fish", "gluten", "soy"]);
  assert.equal(plan.hasUnconfirmedAllergens, false);
  assert.equal(plan.isComplete, true);
  assert.equal(plan.isOrderable, true);
  assert.equal(plan.availability, "available");
  assert.equal(plan.shapeLabel, "2 days · Breakfast, Lunch");
  assert.deepEqual(plan.goalLabels, ["Lose weight or get leaner"]);
  // Day 1: 300 + 600 kcal; day 2: 500 + 500 kcal; average (900 + 1000) / 2.
  assert.equal(plan.days[0].nutrition.calories, 900);
  assert.equal(plan.nutrition.averageDaily.calories, 950);
  assert.equal(plan.nutrition.averageDaily.proteinG, (20 + 45 + 30 + 30) / 2);
  assert.equal(plan.days[0].meals[1].variantName, "Fish");
});

test("unavailable meals, incomplete schedules and sold-out plans are not orderable", () => {
  const soldOutOption = hydrated({ meal_plan_items: planRow().meal_plan_items.map((item) => (item.variant_id ? { ...item, variant_id: IDS.bowlChicken } : item)) });
  assert.equal(soldOutOption.isOrderable, false);
  assert.equal(soldOutOption.availability, "unavailable");
  assert.match(soldOutOption.mealProblems[0].message, /Chicken is currently unavailable/);

  const hiddenMeal = hydrated({}, menu().filter((item) => item.id !== IDS.eggs));
  assert.equal(hiddenMeal.isOrderable, false);
  assert.equal(hiddenMeal.hasUnconfirmedAllergens, true, "a missing meal's allergens are unknown");
  assert.equal(hiddenMeal.days[0].meals[0].name, "Unavailable meal");

  const soldOutMeal = hydrated({}, menu().map((item) => (item.id === IDS.rice ? product({ id: IDS.rice, name: "Jollof rice", status: "sold_out" }) : item)));
  assert.equal(soldOutMeal.isOrderable, false);

  const incomplete = hydrated({ meal_plan_items: planRow().meal_plan_items.slice(1) });
  assert.equal(incomplete.isComplete, false);
  assert.equal(incomplete.isOrderable, false);

  const soldOut = hydrated({ status: "sold_out" });
  assert.equal(soldOut.availability, "sold_out");
  assert.equal(soldOut.isOrderable, false);
  assert.equal(hydrated({ price_kobo: null }).isOrderable, true, "Meal Plan v2: a plan needs no fixed price");
  assert.deepEqual(hydrateMealPlans([normalizeMealPlanRow(planRow({ status: "hidden" }))], menu()), [], "hidden plans are never shown");
});

test("the unconfirmed-allergen flag covers meals and chosen options", () => {
  const unconfirmedMeal = hydrated({}, menu().map((item) => (item.id === IDS.rice ? product({ id: IDS.rice, name: "Jollof rice", allergens_confirmed: false }) : item)));
  assert.equal(unconfirmedMeal.hasUnconfirmedAllergens, true);
  const rawBowl = menu()[2];
  const unconfirmedOption = { ...rawBowl, variants: rawBowl.variants.map((variant) => ({ ...variant, allergensConfirmed: variant.id === IDS.bowlFish ? false : variant.allergensConfirmed })) };
  assert.equal(hydrated({}, [...menu().slice(0, 2), unconfirmedOption]).hasUnconfirmedAllergens, true);
});

test("the recommendation never picks a conflicting plan and explains its match", () => {
  const lean = hydrated();
  const build = hydrateMealPlan(normalizeMealPlanRow(planRow({
    id: IDS.build, slug: "nuede-build", name: "Nuede Build", goal_keys: ["build_muscle"], sort_order: 20,
    meal_plan_items: [1, 2].flatMap((day) => ["breakfast", "lunch"].map((slot) => ({ day_number: day, meal_slot: slot, product_id: IDS.rice, variant_id: null }))),
  })), menu());
  const goalMatch = recommendForAnswers([lean, build], { goal: "build_muscle", allergies: [] });
  assert.equal(goalMatch.recommended.id, IDS.build);
  assert.equal(goalMatch.reason, "Matches your goal: Build muscle · No declared allergens");
  const safe = recommendForAnswers([lean, build], { goal: "lose_weight", allergies: ["egg"] });
  assert.equal(safe.recommended.id, IDS.build, "Lean contains egg, so it is never recommended");
  assert.match(safe.reason, /^Closest safe match for your goal: Lose weight or get leaner · Contains none of your declared allergens$/);
  assert.deepEqual([...safe.conflictsById.get(IDS.lean)], ["egg"]);
  const everyPlan = recommendForAnswers([lean], { goal: "lose_weight", allergies: ["egg"] });
  assert.equal(everyPlan.recommended, null);
  assert.equal(everyPlan.allPlansConflict, true);
  assert.match(recommendForAnswers([build], { goal: "build_muscle", allergies: [], otherAllergies: "kiwi" }).reason, /can't automatically check your other allergies/);
});

test("allergy guidance is required by other allergies alone (Meal Plan v2: selected allergens are swapped)", () => {
  const plan = hydrated();
  assert.deepEqual({ ...getAllergyGuidance(plan, { allergies: ["dairy"], otherAllergies: "" }) }, { otherAllergies: "", required: false });
  const conflict = getAllergyGuidance(plan, { allergies: ["fish", "egg"] });
  assert.equal(conflict.required, false, "a selected allergen in the plan is swapped, never acknowledged");
  const other = getAllergyGuidance(plan, { allergies: [], otherAllergies: "  kiwi  " });
  assert.equal(other.required, true);
  assert.equal(other.otherAllergies, "kiwi");
});

test("meal-plan checkout readiness blocks each problem and says how to fix it", () => {
  const plan = hydrated();
  const codes = (selection, candidate = plan) => getMealPlanCheckoutIssues({ selection, plan: candidate, range: RANGE }).map((issue) => issue.code);
  const ready = { ...validSelection, allergies: [], allergyAcknowledged: false };
  assert.deepEqual(codes(ready), []);
  assert.deepEqual(codes({ ...ready, mealPlanId: null }), [MEAL_PLAN_ISSUE.noPlan]);
  assert.deepEqual(codes(ready, null), [MEAL_PLAN_ISSUE.planUnavailable]);
  assert.deepEqual(codes(ready, hydrated({ status: "sold_out" })), [MEAL_PLAN_ISSUE.planSoldOut]);
  assert.deepEqual(codes(ready, hydrated({}, menu().filter((item) => item.id !== IDS.rice))), [MEAL_PLAN_ISSUE.mealUnavailable]);
  assert.deepEqual(codes(ready, hydrated({ price_kobo: null })), [], "Meal Plan v2: no fixed price is needed");
  const expired = getMealPlanCheckoutIssues({ selection: { ...ready, startDate: "2026-12-01" }, plan, range: RANGE });
  assert.deepEqual(expired.map((issue) => [issue.code, issue.fix]), [[MEAL_PLAN_ISSUE.startDate, "date"]]);
  assert.match(expired[0].message, /Wed 2 Dec to Thu 31 Dec/);
  assert.deepEqual(codes({ ...ready, startDate: "2027-01-01" }), [MEAL_PLAN_ISSUE.startDate]);
  assert.deepEqual(codes({ ...ready, allergies: ["egg"] }), [], "Meal Plan v2: selected allergens need no tick");
  assert.deepEqual(codes({ ...ready, otherAllergies: "kiwi" }), [MEAL_PLAN_ISSUE.acknowledgement], "other allergies alone need the tick");
  assert.deepEqual(codes({ ...ready, allergies: ["egg"], allergyAcknowledged: true }), []);
  assert.equal(isStartDateInRange("2026-12-02", RANGE), true);
  assert.equal(isStartDateInRange("2026-12-02", null), false);
  assert.equal(formatPlanDateRange("2026-11-30", 3), "Mon 30 Nov – Wed 2 Dec");
});

test("the meal-plan submission sends only the plan, date and answers (Cycle 3 contract)", () => {
  const customer = { fullName: "Ada Obi", phone: "08030000000", email: "", address: "12 Example Street, Abuja", landmark: "" };
  const selection = { ...validSelection, otherAllergies: " kiwi " };
  const contract = buildCheckoutSubmission({
    source: "meal-plan", customer, deliveryZoneId: "73000000-0000-4000-8000-000000000001", paymentMethod: "whatsapp",
    cartItems: [{ productId: IDS.rice, variantId: null, addonIds: [], quantity: 1 }], mealPlanId: selection.mealPlanId, startDate: selection.startDate, preferences: selectionPreferences(selection),
    // Meal Plan v2 (Cycle 9): the signature of the server quote the customer saw.
    quoteSignature: "0a1b2c3d",
  });
  assert.deepEqual(Object.keys(contract).sort(), ["customer", "deliveryZoneId", "mealPlanId", "orderType", "paymentMethod", "preferences", "quoteSignature", "startDate"]);
  assert.deepEqual(contract.preferences, { goal: "lose_weight", allergies: ["egg"], otherAllergies: "kiwi", allergyAcknowledged: true });
  assert.equal(checkoutSubmissionSchema.safeParse({ ...contract, priceKobo: 1 }).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse({ ...contract, days: [] }).success, false);
});

test("meal-plan realtime changes refresh the plan query", async () => {
  const requests = [];
  const invalidator = createCatalogInvalidator({ invalidateQueries: ({ queryKey }) => requests.push(queryKey) }, { products: "products", categories: "categories", mealPlans: "meal-plans" }, 0);
  invalidator.mealPlans();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(requests, ["meal-plans", "products"]);
  invalidator.cancel();
});

test("plan pages have metadata, Product/Offer data and sitemap entries; zero plans is valid", () => {
  const plan = { ...normalizeMealPlanRow(planRow()), imageUrl: "https://images.example/lean.webp" };
  const metadata = createSeoMetadata("/meal-plans/nuede-lean", [], [plan]);
  assert.equal(metadata.title, "Nuede Lean Meal Plan in Abuja | Nuede");
  assert.equal(metadata.robots, "index,follow");
  assert.match(metadata.canonical, /\/meal-plans\/nuede-lean$/);
  assert.equal(createSeoMetadata("/meal-plans/unknown", [], [plan]).robots, "noindex,follow");
  const schema = mealPlanSchema(plan);
  assert.equal(schema["@type"], "Product");
  // Meal Plan v2: plans have no fixed price, so no Offer price is published.
  assert.equal(schema.offers, undefined);
  assert.equal(mealPlanSchema({ ...plan, status: "sold_out" })["@type"], "Product");
  assert.equal(isIndexableMealPlan({ ...plan, status: "hidden" }), false);
  const sitemap = createSitemap({ siteUrl: "https://nuede.test", staticPaths: ["/", "/meal-plans"], products: [], mealPlans: [plan, { ...plan, slug: "secret", status: "hidden" }] });
  assert.match(sitemap, /https:\/\/nuede\.test\/meal-plans\/nuede-lean/);
  assert.doesNotMatch(sitemap, /secret/);
  assert.doesNotMatch(createSitemap({ siteUrl: "https://nuede.test", staticPaths: ["/"], products: [] }), /meal-plans\//);
  for (const pathname of ["/meal-plans", "/about", "/faq"]) assert.doesNotMatch(createSeoMetadata(pathname).description, /coming soon|2–7|build your plan/i, pathname);
  assert.ok(NOINDEX_PATHS.includes("/planner"));
});

test("routes add plan pages and keep only the /planner redirect", async () => {
  const router = await read("apps/storefront/src/app/router.jsx");
  const paths = await read("apps/storefront/src/app/routePaths.js");
  assert.match(router, /<Route path="meal-plans" element=\{<MealPlansPage \/>\} \/>/);
  assert.match(router, /<Route path="meal-plans\/:slug" element=\{<MealPlanDetailPage \/>\} \/>/);
  assert.match(router, /<Route path="planner" element=\{<Navigate replace to="\/meal-plans" \/>\} \/>/);
  assert.match(paths, /export const mealPlanPath = \(slug\) => `\/meal-plans\/\$\{encodeURIComponent\(slug\)\}`;/);
  const detail = await read("apps/storefront/src/pages/MealPlanDetailPage.jsx");
  assert.match(detail, /if \(!plan\) return <NotFoundPage \/>;/);
  assert.match(detail, /navigate\(`\$\{storefrontPaths\.checkout\}\?source=meal-plan`\)/);
  assert.match(detail, /type="date"|<StartDateField/);
  const dateField = await read("apps/storefront/src/features/meal-plans/components/StartDateField.jsx");
  assert.match(dateField, /type="date"[\s\S]*min=\{range\.min\}[\s\S]*max=\{range\.max\}/);
});

test("the quiz, recommendation and guidance meet the spec's interaction rules", async () => {
  const quiz = await read("apps/storefront/src/features/meal-plans/components/PlanQuiz.jsx");
  assert.match(quiz, /Step \{step\} of 2/);
  assert.match(quiz, /GOALS\.map/);
  assert.match(quiz, /See my recommendation/);
  assert.match(quiz, /Skip and see all plans/);
  assert.match(quiz, /onSkip\?\.\(\)/, "skipping reveals the hidden plan list");
  assert.match(quiz, /headingRef\.current\?\.focus\(\)/);
  const fields = await read("apps/storefront/src/features/meal-plans/components/AllergyFields.jsx");
  assert.match(fields, /No allergies/);
  assert.match(fields, /Other allergies/);
  assert.match(fields, /ALLERGENS\.map/);
  const page = await read("apps/storefront/src/pages/MealPlansPage.jsx");
  assert.match(page, /role="status" aria-live="polite"/);
  assert.match(page, /Our meal plans are being prepared\./);
  assert.match(page, /const showAllPlans = showResult \|\| skipped;/);
  assert.match(page, /\{showAllPlans \? <section id="all-plans"/, "the plan list waits for the quiz to be answered or skipped");
  const recommendation = await read("apps/storefront/src/features/meal-plans/components/PlanRecommendation.jsx");
  assert.match(recommendation, /dietitian \? <DietitianConsultation allPlansConflict/);
  assert.match(recommendation, /const dietitian = needsDietitian\(result\);/);
  const guidance = await read("apps/storefront/src/features/meal-plans/components/AllergyGuidance.jsx");
  assert.match(guidance, /if \(!guidance\?\.required\) return null;/);
  assert.match(guidance, /DIETITIAN_PHONE/);
  assert.match(guidance, /type="checkbox"[\s\S]*required/);
  const dietitian = await read("apps/storefront/src/features/meal-plans/components/DietitianConsultation.jsx");
  assert.match(dietitian, /useId\(\)/);
});

test("checkout shows plan price, allergies with a Change link and a collapsible schedule", async () => {
  const review = await read("apps/storefront/src/features/checkout/components/CheckoutReview.jsx");
  assert.match(review, /Declared allergies:/);
  assert.match(review, /to=\{mealPlanPath\(plan\.slug\)\}>Change/);
  assert.match(review, /<details[\s\S]*Day-by-day meals[\s\S]*<PlanSchedule/);
  assert.match(review, /"Average nutrition per day"/);
  const section = await read("apps/storefront/src/features/checkout/components/MealPlanCheckoutSection.jsx");
  assert.match(section, /<StartDateField/);
  assert.match(section, /<AllergyGuidance/);
  const page = await read("apps/storefront/src/pages/CheckoutPage.jsx");
  assert.match(page, /const subtotalKobo = isMealPlan \? quote\?\.subtotalKobo \?\? null :/, "Meal Plan v2: the quote's plan price");
  assert.match(page, /useMealPlans\(\{ enabled: isMealPlan \}\)/);
  assert.match(page, /dataset\.orderSubmissionLocked/);
});

test("the custom planner, its tests and the coming-soon content are gone", async () => {
  for (const removed of [
    "apps/storefront/src/pages/PlannerPage.jsx",
    "apps/storefront/src/features/planner",
    "scripts/verify-cycle10-planner.test.js",
    "packages/validation/src/planner.js",
  ]) assert.equal(await exists(removed), false, `${removed} was deleted`);
  const content = await read("apps/storefront/src/features/content/config/storefrontContent.js");
  assert.doesNotMatch(content, /mealPlanPreviews|coming soon/i);
  const validation = JSON.parse(await read("packages/validation/package.json"));
  assert.equal(validation.exports["./planner"], undefined);
  assert.equal(validation.exports["./dates"], "./src/dates.js");
  const dialog = await read("apps/storefront/src/features/product-detail/components/ProductDetailDialog.jsx");
  assert.doesNotMatch(dialog, /allowQuantity|planner slot/);
  assert.match(dialog, /Allergen information not yet confirmed/);
  assert.match(dialog, /Contains: /);
});

test("no storefront source links to the retired planner", async () => {
  /** Returns every storefront source file under a directory. */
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
  const allowed = new Set(["apps/storefront/src/app/routePaths.js", "apps/storefront/src/app/router.jsx", "apps/storefront/src/features/seo/utils/seoMetadata.js"]);
  for (const file of (await walk("apps/storefront/src")).filter((name) => /\.jsx?$/.test(name) && !allowed.has(name))) {
    const source = await read(file);
    assert.doesNotMatch(source, /storefrontPaths\.planner|["'`]\/planner\b/, `${file} links to /planner`);
  }
});

test("customer copy describes live goal-based meal plans", async () => {
  const hero = await read("apps/storefront/src/features/content/components/Hero.jsx");
  assert.match(hero, /title: "Find the plan for your goal"[^\n]*to: storefrontPaths\.mealPlans/);
  const home = await read("apps/storefront/src/pages/HomePage.jsx");
  assert.match(home, /title: "Goal-based meal plans", text: "Five plans, matched to your goal"/);
  const questions = faqs.map(({ question }) => question);
  assert.ok(questions.includes("How do Nuede meal plans work?"));
  assert.ok(questions.includes("What if I have allergies?"));
  assert.doesNotMatch(questions.join(" "), /Do you offer meal plans\?/);
  const allergyAnswer = faqs.find(({ question }) => question === "What if I have allergies?").answer;
  assert.match(allergyAnswer, /\+234 907 601 0745/);
  assert.match(allergyAnswer, /kitchen/);
  for (const file of ["apps/storefront/src/pages/SeoLandingPages.jsx", "apps/storefront/src/pages/HomePage.jsx", "apps/storefront/src/features/content/components/Hero.jsx"]) {
    assert.doesNotMatch(await read(file), /coming soon|2–7|Build (a|your) meal plan/i, file);
  }
});

test("prerendering loads plans, seeds them into the cache and emits plan pages", async () => {
  const server = await read("apps/storefront/src/entry-server.jsx");
  assert.match(server, /getPublicMealPlans\(\)/);
  assert.match(server, /queryClient\.setQueryData\(mealPlanQueryKeys\.all, catalog\.mealPlans \|\| \[\]\)/);
  const main = await read("apps/storefront/src/main.jsx");
  assert.match(main, /queryClient\.setQueryData\(mealPlanQueryKeys\.all, prerenderData\.mealPlans \|\| \[\]\)/);
  const build = await read("scripts/build-storefront.mjs");
  assert.match(build, /strictMealPlans: production/);
  assert.match(build, /for \(const pathname of \[\.\.\.staticPaths, \.\.\.mealPlanPaths, \.\.\.productPaths\]\) await emit\(pathname\);/);
  assert.match(build, /createSitemap\(\{ siteUrl, staticPaths, products: publicProducts, mealPlans: publicMealPlans \}\)/);
  assert.match(build, /for \(const pathname of \["\/saved", "\/planner", "\/checkout", "\/payment"\]\) await emit\(pathname, \{ prerender: false \}\);/);
  const api = await read("apps/storefront/src/features/meal-plans/api/mealPlansApi.js");
  assert.match(api, /from\("meal_plans"\)/);
  assert.match(api, /meal_plan_items\(id,day_number,meal_slot,product_id,variant_id\)/);
  assert.doesNotMatch(api, /created_at|updated_at/, "only columns granted to guests are read");
});
