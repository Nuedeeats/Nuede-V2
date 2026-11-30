// Meal Plan v2 Cycle 8: substitution and pricing engine (pure logic).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyMealPlanDiscount,
  MEAL_PLAN_PRICING_FLAGS,
  mealCostKey,
  mealPlanQuoteSignature,
  mealPlanQuoteText,
  priceMealPlan,
} from "@nuede/domain/meal-plan-pricing";
import {
  findMealVariant,
  isMealConfirmed,
  isMealOrderable,
  mealAllergens,
  mealPriceKobo,
  substitutePlanMeals,
} from "@nuede/domain/meal-plan-substitution";
import { recommendMealPlan } from "@nuede/domain/meal-plans";
import { ALLERGEN_KEYS, MEAL_SLOT_KEYS } from "@nuede/validation/meal-plans";

import { validateOrderContext } from "../supabase/functions/_shared/order/catalog.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// Fixtures and a seeded PRNG (test-only; the engine itself has no randomness).

/** Mulberry32: a small deterministic PRNG so every run sees the same cases. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds a standard meal in the CatalogProduct shape. */
function standard(id, overrides = {}) {
  return {
    id,
    productType: "standard",
    status: "available",
    priceKobo: 500_000,
    allergens: [],
    allergensConfirmed: true,
    mealSlots: ["breakfast", "lunch", "dinner", "snack"],
    calories: 500,
    sortOrder: 0,
    defaultVariantId: null,
    variants: [],
    ...overrides,
  };
}

/** Builds a grouped meal option in the CatalogVariant shape. */
function option(id, overrides = {}) {
  return { id, status: "available", priceKobo: 500_000, allergens: [], allergensConfirmed: true, calories: 500, sortOrder: 0, ...overrides };
}

/** Builds a grouped meal whose options are given. */
function grouped(id, variants, overrides = {}) {
  return standard(id, { productType: "grouped", priceKobo: null, calories: null, variants, defaultVariantId: null, ...overrides });
}

/** Builds a catalog Map from products. */
function catalogOf(...products) {
  return new Map(products.map((product) => [product.id, product]));
}

/** Builds a plan item. */
function item(dayNumber, mealSlot, productId, variantId = null) {
  return { dayNumber, mealSlot, productId, variantId };
}

/** Picks a random subset of keys. */
function randomSubset(random, keys, probability) {
  return keys.filter(() => random() < probability);
}

/** Picks one random element. */
function pick(random, values) {
  return values[Math.floor(random() * values.length)];
}

/** Generates a random catalog with every state the engine must handle. */
function randomCatalog(random) {
  const statuses = ["available", "available", "available", "sold_out", "hidden"];
  const productCount = 3 + Math.floor(random() * 9);
  const products = [];
  for (let index = 0; index < productCount; index += 1) {
    const id = `p${index}-${Math.floor(random() * 1000)}`;
    const base = {
      id,
      status: pick(random, statuses),
      allergens: randomSubset(random, ALLERGEN_KEYS, 0.12),
      allergensConfirmed: random() < 0.8,
      mealSlots: randomSubset(random, MEAL_SLOT_KEYS, 0.5),
      calories: random() < 0.85 ? 200 + Math.floor(random() * 800) : null,
      sortOrder: Math.floor(random() * 4),
    };
    if (random() < 0.35) {
      const variants = [];
      const variantCount = 1 + Math.floor(random() * 4);
      for (let variantIndex = 0; variantIndex < variantCount; variantIndex += 1) {
        variants.push(option(`${id}-v${variantIndex}`, {
          status: pick(random, statuses),
          priceKobo: random() < 0.9 ? 100_000 + Math.floor(random() * 900) * 100 : null,
          allergens: randomSubset(random, ALLERGEN_KEYS, 0.12),
          allergensConfirmed: random() < 0.8,
          calories: random() < 0.85 ? 200 + Math.floor(random() * 800) : null,
          sortOrder: Math.floor(random() * 3),
        }));
      }
      const defaultVariantId = random() < 0.6 ? pick(random, variants).id : null;
      products.push(grouped(id, variants, { ...base, defaultVariantId }));
    } else {
      products.push(standard(id, { ...base, priceKobo: random() < 0.9 ? 100_000 + Math.floor(random() * 900) * 100 : null }));
    }
  }
  return products;
}

/** Generates a random plan schedule from a catalog. */
function randomPlan(random, products) {
  const days = 1 + Math.floor(random() * 5);
  let slots = randomSubset(random, MEAL_SLOT_KEYS, 0.6);
  if (slots.length === 0) slots = ["lunch"];
  const items = [];
  for (let day = 1; day <= days; day += 1) {
    for (const slot of slots) {
      const product = pick(random, products);
      const variantId = product.productType === "grouped" ? pick(random, product.variants).id : null;
      items.push(item(day, slot, product.id, variantId));
    }
  }
  return items;
}

/** Returns a shuffled copy (seeded). */
function shuffled(random, values) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

// Independent brute-force predicates for the property test. They read the raw
// fields directly instead of reusing the engine's helpers.
function rawOrderable(product, variant) {
  if (product.status !== "available") return false;
  const priced = (value) => Number.isSafeInteger(value) && value >= 0;
  if (product.productType === "grouped") {
    return Boolean(variant) && product.variants.includes(variant) && variant.status === "available" && priced(variant.priceKobo);
  }
  return !variant && product.productType === "standard" && priced(product.priceKobo);
}
function rawConfirmed(product, variant) {
  return product.allergensConfirmed === true && (!variant || variant.allergensConfirmed === true);
}
function rawSafe(product, variant, allergies) {
  return ![...product.allergens, ...(variant?.allergens ?? [])].some((key) => allergies.includes(key));
}
function rawQualifies(product, variant, allergies) {
  return rawOrderable(product, variant) && rawConfirmed(product, variant) && rawSafe(product, variant, allergies);
}
function rawVariant(product, variantId) {
  return variantId ? product.variants.find(({ id }) => id === variantId) ?? null : null;
}

// ---------------------------------------------------------------------------
// Safety property and determinism

// Cycle 12: NUEDE_SAFETY_CASES raises the case count for a one-off long run
// (for example 10000); the default keeps `npm test` fast.
const SAFETY_CASES = Number.parseInt(process.env.NUEDE_SAFETY_CASES ?? "", 10) || 2_500;

test(`safety property: ${SAFETY_CASES} random catalogs never schedule an unsafe or unconfirmed meal`, () => {
  const random = seededRandom(20261130);
  const seen = { swaps: 0, sameMealSwaps: 0, unresolved: 0, unconfirmedReason: 0, kept: 0 };
  for (let run = 0; run < SAFETY_CASES; run += 1) {
    const products = randomCatalog(random);
    const catalog = catalogOf(...products);
    const items = randomPlan(random, products);
    const allergies = randomSubset(random, ALLERGEN_KEYS, random() < 0.15 ? 0 : 0.2);
    const result = substitutePlanMeals({ items, catalog, allergies });

    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.items) && Object.isFrozen(result.unresolved));
    assert.equal(result.items.length, items.length);
    const unresolvedKeys = new Set(result.unresolved.map(({ dayNumber, mealSlot }) => `${dayNumber}:${mealSlot}`));
    assert.equal(unresolvedKeys.size, result.unresolved.length);
    const resolvedAllergens = new Set();

    for (const entry of result.items) {
      const product = catalog.get(entry.productId);
      const variant = rawVariant(product, entry.variantId);
      const key = `${entry.dayNumber}:${entry.mealSlot}`;
      const original = items.find((scheduled) => scheduled.dayNumber === entry.dayNumber && scheduled.mealSlot === entry.mealSlot);
      if (unresolvedKeys.has(key)) {
        // Unresolved slots keep their original meal and are never "replaced".
        assert.equal(entry.replaced, null);
        assert.equal(entry.productId, original.productId);
        continue;
      }
      if (allergies.length > 0) {
        assert.ok(rawConfirmed(product, variant), `run ${run}: ${key} is unconfirmed`);
        assert.ok(rawSafe(product, variant, allergies), `run ${run}: ${key} contains a selected allergen`);
      }
      if (entry.replaced) {
        seen.swaps += 1;
        if (entry.productId === original.productId) seen.sameMealSwaps += 1;
        assert.deepEqual(entry.replaced, { productId: original.productId, variantId: original.variantId });
        assert.ok(rawOrderable(product, variant), `run ${run}: swap at ${key} is not orderable`);
        if (entry.productId !== original.productId) assert.ok(product.mealSlots.includes(entry.mealSlot), "swap respects slot tags");
      } else {
        seen.kept += 1;
        assert.equal(entry.productId, original.productId);
        assert.equal(entry.variantId, original.variantId);
      }
      [...product.allergens, ...(variant?.allergens ?? [])].forEach((allergen) => resolvedAllergens.add(allergen));
    }

    for (const failure of result.unresolved) {
      seen.unresolved += 1;
      if (failure.reason === "unconfirmed") seen.unconfirmedReason += 1;
      const original = catalog.get(failure.productId);
      // Brute force: no other option of the same meal, and no other meal
      // tagged for this slot (with any of its options), qualifies.
      for (const variant of original.variants) {
        if (variant.id === failure.variantId) continue;
        assert.ok(!rawQualifies(original, variant, allergies), `run ${run}: missed same-meal option ${variant.id}`);
      }
      for (const product of products) {
        if (product.id === original.id || !product.mealSlots.includes(failure.mealSlot)) continue;
        const choices = product.productType === "grouped" ? product.variants : [null];
        for (const variant of choices) {
          assert.ok(!rawQualifies(product, variant, allergies), `run ${run}: missed ${product.id} for ${failure.mealSlot}`);
        }
      }
      const originalVariant = rawVariant(original, failure.variantId);
      const conflicts = ALLERGEN_KEYS.filter((key) => allergies.includes(key)
        && [...original.allergens, ...(originalVariant?.allergens ?? [])].includes(key));
      assert.deepEqual(failure.allergens, conflicts);
      assert.equal(failure.reason, conflicts.length ? "allergen" : "unconfirmed");
    }

    assert.equal(result.substitutionCount, result.items.filter(({ replaced }) => replaced).length);
    assert.deepEqual(result.planAllergens, ALLERGEN_KEYS.filter((key) => resolvedAllergens.has(key)));
  }
  // The generator must actually reach every path, or the property proves little.
  for (const [path, count] of Object.entries(seen)) assert.ok(count > 50, `${path} was exercised only ${count} times`);
  if (process.env.NUEDE_SAFETY_CASES) console.log(`Cycle 8 safety property: ${SAFETY_CASES} cases, paths ${JSON.stringify(seen)}`);
});

test("determinism: shuffled catalog insertion order and item order give identical output", () => {
  const random = seededRandom(8);
  for (let run = 0; run < 400; run += 1) {
    const products = randomCatalog(random);
    const items = randomPlan(random, products);
    const allergies = randomSubset(random, ALLERGEN_KEYS, 0.25);
    const first = substitutePlanMeals({ items, catalog: catalogOf(...products), allergies });
    const second = substitutePlanMeals({
      items: shuffled(random, items),
      catalog: catalogOf(...shuffled(random, products)),
      allergies: shuffled(random, allergies),
    });
    assert.deepEqual(second, first);
    assert.deepEqual(substitutePlanMeals({ items, catalog: catalogOf(...products), allergies }), first, "repeat call");
  }
});

// ---------------------------------------------------------------------------
// Substitution rules

test("no allergies: output equals input and nothing is swapped, even for unconfirmed meals", () => {
  const catalog = catalogOf(
    standard("a", { allergens: ["dairy"], allergensConfirmed: false }),
    grouped("g", [option("g1", { allergens: ["egg"] })], { defaultVariantId: "g1" }),
  );
  const items = [item(2, "dinner", "a"), item(1, "lunch", "g", "g1"), item(1, "breakfast", "a")];
  const result = substitutePlanMeals({ items, catalog, allergies: [] });
  assert.equal(result.substitutionCount, 0);
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.items.map(({ dayNumber, mealSlot, productId, variantId }) => ({ dayNumber, mealSlot, productId, variantId })), [
    item(1, "breakfast", "a"), item(1, "lunch", "g", "g1"), item(2, "dinner", "a"),
  ]);
  assert.ok(result.items.every(({ replaced, reasonAllergens }) => replaced === null && reasonAllergens.length === 0));
  assert.deepEqual(result.planAllergens, ["dairy", "egg"]);
});

test("a same-meal option is preferred over another meal, and the default option first", () => {
  const catalog = catalogOf(
    grouped("rice", [
      option("rice-shrimp", { allergens: ["shellfish"], sortOrder: 0 }),
      option("rice-chicken", { sortOrder: 2 }),
      option("rice-beef", { sortOrder: 1 }),
    ], { defaultVariantId: "rice-chicken", mealSlots: ["lunch"] }),
    standard("salad", { calories: 500, priceKobo: 500_000, mealSlots: ["lunch"] }),
  );
  const result = substitutePlanMeals({ items: [item(1, "lunch", "rice", "rice-shrimp")], catalog, allergies: ["shellfish"] });
  assert.deepEqual(result.items[0], {
    dayNumber: 1, mealSlot: "lunch", productId: "rice", variantId: "rice-chicken",
    replaced: { productId: "rice", variantId: "rice-shrimp" }, reasonAllergens: ["shellfish"],
  });

  // Without a qualifying default, the lowest sortOrder (then id) wins.
  catalog.get("rice").defaultVariantId = "rice-shrimp";
  const fallback = substitutePlanMeals({ items: [item(1, "lunch", "rice", "rice-shrimp")], catalog, allergies: ["shellfish"] });
  assert.equal(fallback.items[0].variantId, "rice-beef");

  // When the meal itself (not the option) has the allergen, no option qualifies.
  catalog.get("rice").allergens = ["shellfish"];
  const otherMeal = substitutePlanMeals({ items: [item(1, "lunch", "rice", "rice-chicken")], catalog, allergies: ["shellfish"] });
  assert.equal(otherMeal.items[0].productId, "salad");
});

test("other-meal ranking: unused today, fewer prior uses, closest calories, closest price, sortOrder, id", () => {
  const unsafe = standard("unsafe", { allergens: ["fish"], calories: 600, priceKobo: 600_000 });
  const rank = (...candidates) => substitutePlanMeals({
    items: [item(1, "lunch", "unsafe")],
    catalog: catalogOf(unsafe, ...candidates),
    allergies: ["fish"],
  }).items[0].productId;

  assert.equal(rank(standard("far", { calories: 900 }), standard("near", { calories: 610 })), "near", "closest calories");
  assert.equal(rank(standard("unknown", { calories: null }), standard("far", { calories: 1_500 })), "far", "unknown calories last");
  assert.equal(rank(
    standard("cheap", { calories: 610, priceKobo: 100_000 }),
    standard("close", { calories: 590, priceKobo: 590_000 }),
  ), "close", "same calorie gap → closest price");
  assert.equal(rank(standard("b", { sortOrder: 1 }), standard("c", { sortOrder: 0 })), "c", "then sortOrder");
  assert.equal(rank(standard("b"), standard("a")), "a", "then id");
});

test("same-day repeats are avoided when possible, and substitutes are spread across the plan", () => {
  const catalog = catalogOf(
    standard("eggs", { allergens: ["egg"], calories: 500 }),
    standard("oats", { calories: 500, mealSlots: ["breakfast", "lunch"] }),
    standard("yam", { calories: 800, mealSlots: ["lunch"] }),
  );
  // Day 1 already has oats at breakfast, so lunch prefers yam despite worse calories.
  const sameDay = substitutePlanMeals({ items: [item(1, "breakfast", "oats"), item(1, "lunch", "eggs")], catalog, allergies: ["egg"] });
  assert.equal(sameDay.items[1].productId, "yam");

  // A repeat is used when it is the only safe option.
  catalog.get("yam").status = "sold_out";
  const unavoidable = substitutePlanMeals({ items: [item(1, "breakfast", "oats"), item(1, "lunch", "eggs")], catalog, allergies: ["egg"] });
  assert.equal(unavoidable.items[1].productId, "oats");
  assert.deepEqual(unavoidable.unresolved, []);

  // Spread: oats is closest each day, but a second use ranks behind yam's first.
  catalog.get("yam").status = "available";
  const spread = substitutePlanMeals({
    items: [1, 2, 3, 4].map((day) => item(day, "lunch", "eggs")),
    catalog,
    allergies: ["egg"],
  });
  assert.deepEqual(spread.items.map(({ productId }) => productId), ["oats", "yam", "oats", "yam"]);
  assert.equal(spread.substitutionCount, 4);
});

test("slot tags are respected: untagged and other-slot meals are never substitutes", () => {
  const catalog = catalogOf(
    standard("fish", { allergens: ["fish"] }),
    standard("untagged", { mealSlots: [] }),
    standard("dinner-only", { mealSlots: ["dinner"] }),
  );
  const result = substitutePlanMeals({ items: [item(1, "lunch", "fish")], catalog, allergies: ["fish"] });
  assert.equal(result.items[0].productId, "fish");
  assert.deepEqual(result.unresolved, [{ dayNumber: 1, mealSlot: "lunch", productId: "fish", variantId: null, reason: "allergen", allergens: ["fish"] }]);
  catalog.get("untagged").mealSlots = ["lunch"];
  assert.equal(substitutePlanMeals({ items: [item(1, "lunch", "fish")], catalog, allergies: ["fish"] }).items[0].productId, "untagged");
});

test("unconfirmed originals are swapped when allergies exist; unconfirmed candidates are never chosen", () => {
  const catalog = catalogOf(
    standard("mystery", { allergensConfirmed: false, allergens: [] }),
    standard("unconfirmed", { allergensConfirmed: false, calories: 500 }),
    grouped("bowl", [option("bowl-unconfirmed", { allergensConfirmed: false }), option("bowl-ok", { calories: 900, sortOrder: 5 })]),
    standard("safe", { calories: 1_200 }),
  );
  const result = substitutePlanMeals({ items: [item(1, "lunch", "mystery")], catalog, allergies: ["peanut"] });
  // Closest calories among confirmed choices: bowl-ok (900) beats safe (1,200).
  assert.deepEqual(result.items[0], {
    dayNumber: 1, mealSlot: "lunch", productId: "bowl", variantId: "bowl-ok",
    replaced: { productId: "mystery", variantId: null }, reasonAllergens: [],
  });

  // Only unconfirmed candidates left → unresolved with reason "unconfirmed".
  catalog.get("bowl").variants[1].allergensConfirmed = false;
  catalog.get("safe").allergensConfirmed = false;
  const blocked = substitutePlanMeals({ items: [item(1, "lunch", "mystery")], catalog, allergies: ["peanut"] });
  assert.deepEqual(blocked.unresolved, [{ dayNumber: 1, mealSlot: "lunch", productId: "mystery", variantId: null, reason: "unconfirmed", allergens: [] }]);
  assert.deepEqual(blocked.planAllergens, [], "unresolved meals do not contribute plan allergens");

  // An unconfirmed option on a confirmed meal is also swapped.
  const optionCatalog = catalogOf(grouped("g", [option("g-a", { allergensConfirmed: false }), option("g-b")], { defaultVariantId: "g-a" }));
  const swapped = substitutePlanMeals({ items: [item(1, "lunch", "g", "g-a")], catalog: optionCatalog, allergies: ["soy"] });
  assert.equal(swapped.items[0].variantId, "g-b");
});

test("sold-out, hidden and unpriced candidates (meals and options) are never chosen", () => {
  const catalog = catalogOf(
    standard("dairy", { allergens: ["dairy"] }),
    standard("sold", { status: "sold_out" }),
    standard("hidden", { status: "hidden" }),
    standard("unpriced", { priceKobo: null }),
    grouped("options", [
      option("o-sold", { status: "sold_out" }),
      option("o-hidden", { status: "hidden" }),
      option("o-unpriced", { priceKobo: null }),
    ]),
    grouped("parent-sold", [option("ps-ok")], { status: "sold_out" }),
  );
  const result = substitutePlanMeals({ items: [item(1, "dinner", "dairy")], catalog, allergies: ["dairy"] });
  assert.equal(result.unresolved.length, 1);
  catalog.get("options").variants.push(option("o-ok", { sortOrder: 9 }));
  const fixed = substitutePlanMeals({ items: [item(1, "dinner", "dairy")], catalog, allergies: ["dairy"] });
  assert.deepEqual([fixed.items[0].productId, fixed.items[0].variantId], ["options", "o-ok"]);
});

test("invalid inputs throw instead of being reported as safe", () => {
  const catalog = catalogOf(standard("a"));
  assert.throws(() => substitutePlanMeals({ items: [item(1, "lunch", "missing")], catalog, allergies: [] }), /not in the catalog/);
  assert.throws(() => substitutePlanMeals({ items: [item(1, "lunch", "a", "nope")], catalog, allergies: [] }), /does not belong/);
  assert.throws(() => substitutePlanMeals({ items: [item(1, "lunch", "a")], catalog, allergies: ["mustard"] }), /Unknown allergen/);
  assert.throws(() => substitutePlanMeals({ items: [item(0, "lunch", "a")], catalog, allergies: [] }), /Day numbers/);
  assert.throws(() => substitutePlanMeals({ items: [item(1, "brunch", "a")], catalog, allergies: [] }), /Unknown meal slot/);
  assert.throws(() => substitutePlanMeals({ items: [], catalog: {}, allergies: [] }), /Map/);
});

// ---------------------------------------------------------------------------
// Catalog helpers

test("catalog helpers: allergens, confirmation and price", () => {
  const meal = grouped("g", [option("g1", { allergens: ["sesame", "dairy"], priceKobo: 250_000 })], { allergens: ["egg", "dairy"] });
  const variant = findMealVariant(meal, "g1");
  assert.deepEqual(mealAllergens(meal, variant), ["dairy", "egg", "sesame"]);
  assert.ok(Object.isFrozen(mealAllergens(meal, variant)));
  assert.equal(isMealConfirmed(meal, variant), true);
  assert.equal(isMealConfirmed({ ...meal, allergensConfirmed: false }, variant), false);
  assert.equal(isMealConfirmed(meal, { ...variant, allergensConfirmed: false }), false);
  assert.equal(mealPriceKobo(meal, variant), 250_000);
  assert.equal(mealPriceKobo(standard("s", { priceKobo: 0 })), 0);
  assert.throws(() => mealPriceKobo(meal, null), /priced option/);
  assert.throws(() => mealPriceKobo(standard("s", { priceKobo: null })), /no price/);
  assert.equal(findMealVariant(meal, "other"), null);
});

test("isMealOrderable agrees with the order engine's catalog checks", () => {
  const random = seededRandom(77);
  const request = { paymentMethod: "whatsapp" };
  const baseContext = {
    checkoutSettings: { whatsapp_enabled: true, paystack_enabled: true },
    deliveryZone: { id: "z", fee_kobo: 0, is_active: true },
    addons: [],
    assignments: [],
  };
  const statuses = ["available", "available", "sold_out", "hidden"];
  const prices = [null, 0, 150_000, 150_000, -1, 1.5, "250000"];
  let orderable = 0;
  for (let run = 0; run < 1_500; run += 1) {
    const productType = pick(random, ["standard", "grouped", "grouped", "bundle"]);
    const variants = [option("v1", { status: pick(random, statuses), priceKobo: pick(random, prices) })];
    const product = standard("p", { productType, status: pick(random, statuses), priceKobo: pick(random, prices), variants });
    const chosen = pick(random, [null, variants[0], option("foreign")]);
    const domain = isMealOrderable(product, chosen);
    const rows = {
      ...baseContext,
      products: [{ id: "p", product_type: productType, status: product.status, price_kobo: product.priceKobo }],
      variants: [
        { id: "v1", product_id: "p", status: variants[0].status, price_kobo: variants[0].priceKobo },
        { id: "foreign", product_id: "other", status: "available", price_kobo: 100 },
      ],
    };
    let server = true;
    try {
      validateOrderContext(request, [{ configuration: { productId: "p", variantId: chosen?.id ?? null, addonIds: [] } }], rows);
    } catch (error) {
      assert.equal(error.name, "OrderError");
      server = false;
    }
    assert.equal(domain, server, `run ${run}: ${JSON.stringify({ productType, product: product.status, chosen: chosen?.id })}`);
    if (domain) orderable += 1;
  }
  assert.ok(orderable > 40 && orderable < 1_400, `both outcomes were exercised (${orderable} orderable)`);
});

// ---------------------------------------------------------------------------
// Pricing

/** Builds standard meals whose prices sum exactly to `total`. */
function pricedMeals(total, count) {
  const each = Math.floor(total / count);
  return Array.from({ length: count }, (_, index) => standard(`m${String(index).padStart(2, "0")}`, {
    priceKobo: index === count - 1 ? total - each * (count - 1) : each,
  }));
}

/** Builds pricing inputs for a meals total and a cost total spread over the meals. */
function pricingCase({ total, count = 2, costTotal = null, missingCost = false }) {
  const meals = pricedMeals(total, count);
  const costs = new Map();
  if (costTotal !== null) {
    const each = Math.floor(costTotal / count);
    meals.forEach((meal, index) => costs.set(`product:${meal.id}`, index === count - 1 ? costTotal - each * (count - 1) : each));
  }
  if (missingCost) costs.delete(`product:${meals[0].id}`);
  return {
    items: meals.map((meal, index) => item(index + 1, "lunch", meal.id)),
    catalog: catalogOf(...meals),
    costs,
  };
}

/** Projects the worked-example columns. */
function summary(result) {
  return { subtotal: result.subtotalKobo, discount: result.discountKobo, bps: result.appliedDiscountBps, flags: [...result.flags] };
}

test("pricing: the seven worked examples give the exact numbers", () => {
  const examples = [
    [1, { total: 5_000_000, costTotal: 1 }, { discountBps: 1000, minMarginBps: 0, minPricePerMealKobo: null }, { subtotal: 4_500_000, discount: 500_000, bps: 1000, flags: [] }],
    [2, { total: 5_000_000, costTotal: 3_800_000 }, { discountBps: 1000, minMarginBps: 2000, minPricePerMealKobo: null }, { subtotal: 4_750_000, discount: 250_000, bps: 500, flags: ["discount_capped_by_margin"] }],
    [3, { total: 5_000_000, costTotal: 4_200_000 }, { discountBps: 1000, minMarginBps: 2000, minPricePerMealKobo: null }, { subtotal: 5_000_000, discount: 0, bps: 0, flags: ["below_margin_at_full_price"] }],
    [4, { total: 5_000_000, costTotal: 3_000_000, missingCost: true }, { discountBps: 1000, minMarginBps: 2000, minPricePerMealKobo: null }, { subtotal: 5_000_000, discount: 0, bps: 0, flags: ["cost_missing"] }],
    [5, { total: 1_234_567, count: 1, costTotal: 1 }, { discountBps: 750, minMarginBps: 0, minPricePerMealKobo: null }, { subtotal: 1_142_000, discount: 92_567, bps: 749, flags: [] }],
    [6, { total: 5_000_000, count: 15, costTotal: 1 }, { discountBps: 1500, minMarginBps: 0, minPricePerMealKobo: 300_000 }, { subtotal: 4_500_000, discount: 500_000, bps: 1000, flags: ["min_price_floor_applied"] }],
    [7, { total: 5_000_000, costTotal: 1 }, { discountBps: 0, minMarginBps: 0, minPricePerMealKobo: null }, { subtotal: 5_000_000, discount: 0, bps: 0, flags: [] }],
  ];
  for (const [number, shape, settings, expected] of examples) {
    const input = pricingCase(shape);
    const result = priceMealPlan({ ...input, settings });
    assert.equal(result.mealsTotalKobo, shape.total, `example ${number} total`);
    assert.deepEqual(summary(result), expected, `example ${number}`);
    assert.equal(result.marginChecked, true);
    assert.equal(result.costTotalKobo, shape.missingCost ? null : shape.costTotal, `example ${number} cost total`);
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.flags));
    // "any" cost: examples without a margin rule give the same price with no costs at all.
    if (settings.minMarginBps === 0) {
      assert.deepEqual(summary(priceMealPlan({ ...input, costs: new Map(), settings })), expected, `example ${number}, no costs`);
    }
  }
});

test("pricing: preview mode (costs = null) never claims a margin check", () => {
  const input = pricingCase({ total: 5_000_000, costTotal: 4_200_000 });
  const preview = priceMealPlan({ ...input, costs: null, settings: { discountBps: 1000, minMarginBps: 2000, minPricePerMealKobo: null } });
  assert.deepEqual(summary(preview), { subtotal: 4_500_000, discount: 500_000, bps: 1000, flags: [] });
  assert.equal(preview.marginChecked, false);
  assert.equal(preview.costTotalKobo, null);
  // The minimum price per meal is not cost data, so preview still applies it.
  const floored = priceMealPlan({ ...input, costs: null, settings: { discountBps: 1000, minMarginBps: 0, minPricePerMealKobo: 2_400_000 } });
  assert.deepEqual(summary(floored), { subtotal: 4_800_000, discount: 200_000, bps: 400, flags: ["min_price_floor_applied"] });
});

test("pricing: the 50% maximum discount, rounding and the cap", () => {
  const settings = { discountBps: 5000, minMarginBps: 0, minPricePerMealKobo: null };
  assert.deepEqual(summary(priceMealPlan({ ...pricingCase({ total: 5_000_000 }), settings })), { subtotal: 2_500_000, discount: 2_500_000, bps: 5000, flags: [] });
  assert.deepEqual(summary(priceMealPlan({ ...pricingCase({ total: 1_234_567, count: 1 }), settings })), { subtotal: 617_300, discount: 617_267, bps: 4999, flags: [] });
  // Rounding up never goes above the undiscounted total.
  assert.deepEqual(summary(priceMealPlan({ ...pricingCase({ total: 1_250, count: 1 }), settings: { ...settings, discountBps: 1 } })), { subtotal: 1_250, discount: 0, bps: 0, flags: [] });
  // A minimum price above the total is capped at the total.
  assert.equal(priceMealPlan({ ...pricingCase({ total: 5_000_000 }), settings: { ...settings, minPricePerMealKobo: 9_000_000 } }).subtotalKobo, 5_000_000);
  // Matches the Cycle 7 discount helper when no other rule applies.
  for (const total of [0, 1, 99, 101, 1_234_567, 5_000_000]) {
    for (const discountBps of [0, 1, 750, 2500, 5000]) {
      const expected = applyMealPlanDiscount({ mealsTotalKobo: total, discountBps });
      const result = priceMealPlan({ ...pricingCase({ total, count: 1 }), settings: { ...settings, discountBps } });
      assert.deepEqual([result.subtotalKobo, result.discountKobo], [expected.subtotalKobo, expected.discountKobo]);
    }
  }
});

test("pricing: missing prices, overflow and invalid settings throw", () => {
  const settings = { discountBps: 1000, minMarginBps: 0, minPricePerMealKobo: null };
  const unpriced = standard("u", { priceKobo: null });
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "u")], catalog: catalogOf(unpriced), costs: null, settings }), /no price/);
  const group = grouped("g", [option("g1", { priceKobo: null })]);
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "g", "g1")], catalog: catalogOf(group), costs: null, settings }), /priced option/);
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "g")], catalog: catalogOf(group), costs: null, settings }), /priced option/);
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "x")], catalog: catalogOf(group), costs: null, settings }), /not in the catalog/);

  const huge = catalogOf(standard("h", { priceKobo: Number.MAX_SAFE_INTEGER }), standard("one", { priceKobo: 1 }));
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "h"), item(1, "dinner", "one")], catalog: huge, costs: null, settings }), /too large/);
  assert.equal(priceMealPlan({ items: [item(1, "lunch", "h")], catalog: huge, costs: null, settings: { ...settings, discountBps: 0 } }).subtotalKobo, Number.MAX_SAFE_INTEGER);
  const bigCosts = new Map([["product:h", Number.MAX_SAFE_INTEGER], ["product:one", 1]]);
  const twoMeals = catalogOf(standard("h", { priceKobo: 10 }), standard("one", { priceKobo: 1 }));
  assert.throws(() => priceMealPlan({ items: [item(1, "lunch", "h"), item(1, "dinner", "one")], catalog: twoMeals, costs: bigCosts, settings }), /too large/);

  const input = pricingCase({ total: 5_000_000 });
  assert.throws(() => priceMealPlan({ ...input, settings: { ...settings, discountBps: 10_001 } }), /discount/);
  assert.throws(() => priceMealPlan({ ...input, settings: { ...settings, discountBps: 12.5 } }), /discount/);
  assert.throws(() => priceMealPlan({ ...input, settings: { ...settings, minMarginBps: 10_000 } }), /minimum margin/);
  assert.throws(() => priceMealPlan({ ...input, settings: { ...settings, minPricePerMealKobo: -1 } }), /minimum price/);
  assert.throws(() => priceMealPlan({ ...input, costs: new Map([["product:m00", 1.5]]), settings }), /Cost/);
});

test("pricing: grouped meals are costed per option; a meal-level cost on a grouped meal is ignored", () => {
  const meal = grouped("g", [option("g1", { priceKobo: 1_000_000 })]);
  const settings = { discountBps: 1000, minMarginBps: 2000, minPricePerMealKobo: null };
  const items = [item(1, "lunch", "g", "g1")];
  const mealLevel = priceMealPlan({ items, catalog: catalogOf(meal), costs: new Map([["product:g", 100]]), settings });
  assert.deepEqual(summary(mealLevel), { subtotal: 1_000_000, discount: 0, bps: 0, flags: ["cost_missing"] });
  const perOption = priceMealPlan({ items, catalog: catalogOf(meal), costs: new Map([["variant:g1", 100]]), settings });
  assert.deepEqual(summary(perOption), { subtotal: 900_000, discount: 100_000, bps: 1000, flags: [] });
  assert.equal(perOption.costTotalKobo, 100);
  assert.equal(mealCostKey(meal, meal.variants[0]), "variant:g1");
  assert.equal(mealCostKey(standard("s"), null), "product:s");
});

test("pricing property: the margin rule always holds unless the plan is flagged", () => {
  const random = seededRandom(4242);
  for (let run = 0; run < 3_000; run += 1) {
    const count = 1 + Math.floor(random() * 30);
    const total = Math.floor(random() * 20_000_000);
    const costTotal = Math.floor(random() * total * 1.2);
    const settings = {
      discountBps: Math.floor(random() * 5001),
      minMarginBps: random() < 0.3 ? 0 : Math.floor(random() * 9001),
      minPricePerMealKobo: random() < 0.5 ? null : Math.floor(random() * 800_000),
    };
    const input = pricingCase({ total, count, costTotal, missingCost: random() < 0.1 });
    const result = priceMealPlan({ ...input, settings });
    const subtotal = BigInt(result.subtotalKobo);
    assert.equal(result.mealsTotalKobo, total);
    assert.ok(result.subtotalKobo <= total && result.subtotalKobo >= 0);
    assert.ok(result.subtotalKobo === total || result.subtotalKobo % 100 === 0, "whole naira unless capped");
    assert.equal(result.discountKobo, total - result.subtotalKobo);
    assert.ok(result.appliedDiscountBps <= settings.discountBps || result.discountKobo === 0);
    assert.ok(result.flags.every((flag) => MEAL_PLAN_PRICING_FLAGS.includes(flag)));
    if (result.flags.includes("cost_missing") || result.flags.includes("below_margin_at_full_price")) {
      assert.equal(result.subtotalKobo, total, "flagged plans sell at full price");
    } else if (settings.minMarginBps > 0) {
      // A4: (price − cost) ÷ price ≥ minimum margin.
      assert.ok((subtotal - BigInt(result.costTotalKobo)) * 10_000n >= BigInt(settings.minMarginBps) * subtotal, `run ${run}`);
    }
    if (settings.minPricePerMealKobo !== null) {
      assert.ok(result.subtotalKobo >= Math.min(total, settings.minPricePerMealKobo * count), "minimum price per meal");
    }
  }
});

test("substitution then pricing: swapped meals are priced at their own price (A2)", () => {
  const catalog = catalogOf(
    standard("peanut-stew", { allergens: ["peanut"], priceKobo: 400_000, calories: 600 }),
    standard("bean-stew", { priceKobo: 450_000, calories: 600 }),
  );
  const swapped = substitutePlanMeals({ items: [item(1, "dinner", "peanut-stew")], catalog, allergies: ["peanut"] });
  const settings = { discountBps: 0, minMarginBps: 0, minPricePerMealKobo: null };
  assert.equal(priceMealPlan({ items: swapped.items, catalog, costs: null, settings }).mealsTotalKobo, 450_000);
});

// ---------------------------------------------------------------------------
// Quote signature

/** Independent FNV-1a 32-bit over UTF-8 for cross-checking. */
function referenceFnv(text) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(text, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

test("quote signature: canonical text, FNV-1a, stable and change-sensitive", () => {
  assert.equal(referenceFnv("a"), "e40c292c", "reference implementation matches the published FNV-1a test vector");
  const base = {
    planId: "plan-1",
    items: [item(2, "lunch", "p2"), item(1, "dinner", "g", "g1"), item(1, "breakfast", "p1")],
    subtotalKobo: 4_500_000,
  };
  assert.equal(mealPlanQuoteText(base), "v1|plan-1|1:breakfast:p1:-;1:dinner:g:g1;2:lunch:p2:-|4500000");
  const signature = mealPlanQuoteSignature(base);
  assert.match(signature, /^[0-9a-f]{8}$/);
  assert.equal(signature, referenceFnv(mealPlanQuoteText(base)));
  assert.equal(mealPlanQuoteSignature({ ...base, items: [...base.items].reverse() }), signature, "item order does not matter");
  assert.equal(mealPlanQuoteSignature(structuredClone(base)), signature, "stable across calls");
  // Non-ASCII text is hashed as UTF-8.
  assert.equal(mealPlanQuoteSignature({ ...base, planId: "plán-₦-🍲" }), referenceFnv(mealPlanQuoteText({ ...base, planId: "plán-₦-🍲" })));

  const variants = [
    { ...base, planId: "plan-2" },
    { ...base, subtotalKobo: 4_500_100 },
    { ...base, items: [item(2, "lunch", "p3"), base.items[1], base.items[2]] },
    { ...base, items: [base.items[0], item(1, "dinner", "g", "g2"), base.items[2]] },
    { ...base, items: [base.items[0], item(1, "dinner", "g", null), base.items[2]] },
    { ...base, items: [item(3, "lunch", "p2"), base.items[1], base.items[2]] },
    { ...base, items: [item(2, "snack", "p2"), base.items[1], base.items[2]] },
  ];
  for (const changed of variants) assert.notEqual(mealPlanQuoteSignature(changed), signature, mealPlanQuoteText(changed));
  assert.throws(() => mealPlanQuoteSignature({ ...base, subtotalKobo: -1 }), /Subtotal/);
  assert.throws(() => mealPlanQuoteSignature({ ...base, planId: "" }), /plan ID/);
});

// ---------------------------------------------------------------------------
// recommendMealPlan

/** Builds a plan record in the shape recommendMealPlan expects. */
function plan(slug, { goalKeys = [], allergens = [], sortOrder = 10, status = "available", ...rest } = {}) {
  return { id: slug, slug, goalKeys, allergens, sortOrder, status, ...rest };
}

test("recommendMealPlan without resolution keeps the exact pre-v2 output shape", () => {
  const plans = [plan("a", { allergens: ["egg"], sortOrder: 1 }), plan("b", { goalKeys: ["build_muscle"], sortOrder: 2 })];
  const result = recommendMealPlan(plans, { goal: "build_muscle", allergies: ["egg"] });
  assert.deepEqual(Object.keys(result), ["recommended", "ranked", "allPlansConflict"]);
  assert.deepEqual(Object.keys(result.ranked[0]), ["plan", "conflicts", "matchesGoal", "recommendable"]);
  assert.deepEqual(result.ranked.map(({ plan: { slug } }) => slug), ["b", "a"]);
  assert.equal(result.recommended.plan.slug, "b");
  assert.equal("allPlansUnresolvable" in result, false);
  assert.deepEqual(recommendMealPlan([], {}), { recommended: null, ranked: [], allPlansConflict: false });
  assert.deepEqual(recommendMealPlan([plan("c", { resolution: null })], {}).ranked[0].recommendable, true, "null resolution means absent");
});

test("recommendMealPlan with resolution: unresolved first, then goal, then fewer swaps, then sortOrder", () => {
  const plans = [
    plan("blocked-goal", { goalKeys: ["lose_weight"], allergens: ["fish"], sortOrder: 1, resolution: { unresolvedCount: 2, substitutionCount: 0 } }),
    plan("many-swaps", { goalKeys: ["lose_weight"], allergens: ["fish"], sortOrder: 2, resolution: { unresolvedCount: 0, substitutionCount: 5 } }),
    plan("few-swaps", { goalKeys: ["lose_weight"], allergens: ["fish"], sortOrder: 3, resolution: { unresolvedCount: 0, substitutionCount: 1 } }),
    plan("no-goal", { sortOrder: 0, resolution: { unresolvedCount: 0, substitutionCount: 0 } }),
    plan("hidden", { status: "hidden", goalKeys: ["lose_weight"], sortOrder: 0, resolution: { unresolvedCount: 0, substitutionCount: 0 } }),
  ];
  const result = recommendMealPlan(plans, { goal: "lose_weight", allergies: ["fish"] });
  assert.deepEqual(result.ranked.map(({ plan: { slug } }) => slug), ["hidden", "few-swaps", "many-swaps", "no-goal", "blocked-goal"]);
  // Conflicts in the original meals no longer block: the swaps remove them.
  assert.equal(result.recommended.plan.slug, "few-swaps");
  assert.equal(result.recommended.substitutionCount, 1);
  assert.equal(result.recommended.unresolvedCount, 0);
  assert.equal(result.ranked.at(-1).recommendable, false);
  assert.equal(result.allPlansUnresolvable, false);
  assert.equal(result.allPlansConflict, false, "the no-goal plan has no conflict");
});

test("recommendMealPlan: allPlansUnresolvable when every orderable plan has unresolved slots", () => {
  const plans = [
    plan("a", { resolution: { unresolvedCount: 1, substitutionCount: 3 } }),
    plan("b", { resolution: { unresolvedCount: 4, substitutionCount: 0 } }),
    plan("c", { isOrderable: false, resolution: { unresolvedCount: 0, substitutionCount: 0 } }),
  ];
  const result = recommendMealPlan(plans, { goal: null, allergies: ["dairy"] });
  assert.equal(result.recommended, null);
  assert.equal(result.allPlansUnresolvable, true);
  assert.equal(recommendMealPlan([plan("x", { status: "sold_out", resolution: { unresolvedCount: 1, substitutionCount: 0 } })], {}).allPlansUnresolvable, false, "needs an orderable plan");
  // A plan without resolution in a mixed list keeps the conflict rule.
  const mixed = recommendMealPlan([plan("a", { resolution: { unresolvedCount: 1, substitutionCount: 0 } }), plan("old", { allergens: [] })], {});
  assert.equal(mixed.recommended.plan.slug, "old");
  assert.equal(mixed.ranked.find(({ plan: { slug } }) => slug === "old").substitutionCount, null);
  assert.equal(mixed.allPlansUnresolvable, false);
  assert.throws(() => recommendMealPlan([plan("bad", { resolution: { unresolvedCount: -1, substitutionCount: 0 } })], {}), /resolution/);
});

// ---------------------------------------------------------------------------
// Purity, exports and documentation

test("the new modules are pure, exported and documented", async () => {
  const packageJson = JSON.parse(await readFile(path.join(repositoryRoot, "packages/domain/package.json"), "utf8"));
  assert.equal(packageJson.exports["./meal-plan-substitution"], "./src/mealPlanSubstitution.js");
  assert.equal(packageJson.exports["./meal-plan-pricing"], "./src/mealPlanPricing.js");

  for (const file of ["packages/domain/src/mealPlanSubstitution.js", "packages/domain/src/mealPlanPricing.js"]) {
    const source = await readFile(path.join(repositoryRoot, file), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\bDate\b|Math\.random|crypto|fetch\(|localStorage|process\.|Deno\./, `${file} must have no I/O, time or randomness`);
    const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map(([, specifier]) => specifier);
    assert.ok(imports.every((specifier) => specifier.startsWith("./") || specifier === "../../validation/src/mealPlans.js"), `${file} imports ${imports}`);
    for (const [, name] of source.matchAll(/^export function (\w+)/gm)) {
      assert.match(source, new RegExp(`\\*/\\r?\\nexport function ${name}\\(`), `${name} needs a JSDoc comment`);
    }
    assert.doesNotMatch(source, /\bfrom "[^"]*(apps|supabase)\//, `${file} must not import app or server code`);
  }
});
