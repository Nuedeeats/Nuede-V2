import { mealPlanQuoteSignature, priceMealPlan } from "@nuede/domain/meal-plan-pricing";
import { mealPlanQuoteRequestSchema } from "@nuede/validation/meal-plan-quote";

import { buildMealCatalog, previewPlanSubstitution } from "../utils/mealPlanCatalog.js";

// Meal Plan v2 (Cycle 10): a deterministic stand-in for `quote-meal-plan`,
// following the mockCheckout.js pattern, so tests and builds without a
// backend can render quotes. It runs the same shared domain engines as the
// server, but in preview mode: no cost data, the margin rule off, and only
// the public-safe rules (discount, minimum price per meal) given by the
// caller. It is never authoritative.

const NO_RULES = Object.freeze({ discountBps: 0, minPricePerMealKobo: null });

/**
 * Returns `{ quotes }` in the public response shape for a quote request.
 * `plans` are normalized plans, `products` normalized menu products and
 * `rules` the discount and minimum price per meal to apply
 * (`{ discountBps, minPricePerMealKobo }`, both off by default).
 */
export async function quoteMealPlansMock(request, { plans = [], products = [], rules = NO_RULES } = {}) {
  const parsed = mealPlanQuoteRequestSchema.parse(request);
  await Promise.resolve();
  const catalog = buildMealCatalog(products);
  const plansById = new Map(plans.map((plan) => [plan.id, plan]));
  const quotes = parsed.mealPlanIds.map((id) => {
    const plan = plansById.get(id);
    if (!plan || !["available", "sold_out"].includes(plan.status)) return { id, error: "MEAL_PLAN_NOT_AVAILABLE" };
    const substitution = previewPlanSubstitution(plan, catalog, parsed.allergies);
    if (!substitution) return { id, error: "MEAL_PLAN_MEAL_UNAVAILABLE" };
    let pricing;
    try {
      const settings = { discountBps: rules.discountBps ?? 0, minMarginBps: 0, minPricePerMealKobo: rules.minPricePerMealKobo ?? null };
      pricing = priceMealPlan({ items: substitution.items, catalog, costs: null, settings });
    } catch {
      return { id, error: "MEAL_PLAN_MEAL_UNAVAILABLE" };
    }
    return {
      id,
      schedule: substitution.items.map(({ dayNumber, mealSlot, productId, variantId, replaced, reasonAllergens }) => ({ dayNumber, mealSlot, productId, variantId, replaced, reasonAllergens: [...reasonAllergens] })),
      unresolved: substitution.unresolved.map(({ dayNumber, mealSlot, productId, variantId, reason, allergens }) => ({ dayNumber, mealSlot, productId, variantId, reason, allergens: [...allergens] })),
      planAllergens: [...substitution.planAllergens],
      mealsTotalKobo: pricing.mealsTotalKobo,
      discountKobo: pricing.discountKobo,
      subtotalKobo: pricing.subtotalKobo,
      appliedDiscountBps: pricing.appliedDiscountBps,
      quoteSignature: mealPlanQuoteSignature({ planId: id, items: substitution.items, subtotalKobo: pricing.subtotalKobo }),
    };
  });
  return Object.freeze({ quotes });
}
