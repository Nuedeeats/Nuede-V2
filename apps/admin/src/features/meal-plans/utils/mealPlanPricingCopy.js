import { formatBasisPointsPercent, MEAL_PLAN_PRICING_FLAGS } from "@nuede/domain/meal-plan-pricing";

// Meal Plan v2 (Cycle 11): admin copy for the pricing engine's flags. Flags,
// cost totals and margins are admin/server-only; nothing here may be used by
// the storefront. Pure: no React or Supabase.

// The Menu page opens with its "No cost price" data-gap filter at this URL.
export const MENU_NO_COST_FILTER_PATH = "/menu?gaps=no_cost";

// Flags that mean the client should look at the plan. A minimum-price floor
// is information only.
export const ATTENTION_PRICING_FLAGS = Object.freeze([
  "discount_capped_by_margin",
  "below_margin_at_full_price",
  "cost_missing",
]);

/** Writes "1 meal has" / "3 meals have". */
function mealsHave(count) {
  return `${count} ${count === 1 ? "meal has" : "meals have"}`;
}

/**
 * Maps pricing flags to plain-language warnings, in the engine's flag order.
 * Unknown flags are ignored. `context` is "plan" for a live plan preview and
 * "order" for a stored order (past tense, no settings or links).
 *
 * @param {readonly string[]} flags
 * @param {{ appliedDiscountBps?: number, minMarginBps?: number|null, missingCostCount?: number|null, context?: "plan"|"order" }} [details]
 * @returns {ReadonlyArray<Readonly<{ flag: string, tone: "warning"|"info", message: string, link: Readonly<{ to: string, label: string }>|null }>>}
 */
export function pricingFlagMessages(flags = [], { appliedDiscountBps = 0, minMarginBps = null, missingCostCount = null, context = "plan" } = {}) {
  const present = new Set(flags);
  const order = context === "order";
  const applied = formatBasisPointsPercent(appliedDiscountBps);
  const margin = Number.isSafeInteger(minMarginBps) && minMarginBps > 0 ? formatBasisPointsPercent(minMarginBps) : null;
  const messages = {
    discount_capped_by_margin: order
      ? `The discount was reduced to ${applied} to keep the minimum margin.`
      : `Discount reduced to ${applied} on this plan to keep your ${margin ? `${margin} ` : "minimum "}margin.`,
    below_margin_at_full_price: order
      ? "Sold at full price: the meals were below the minimum margin even at full price."
      : "Below your minimum margin even at full price. Review meal prices or costs.",
    min_price_floor_applied: order
      ? "The price was raised to the minimum price per meal."
      : "Raised to your minimum price per meal.",
    cost_missing: order
      ? "Some meals had no cost price, so no discount was given."
      : `${Number.isSafeInteger(missingCostCount) && missingCostCount > 0 ? mealsHave(missingCostCount) : "Some meals have"} no cost price, so this plan gets no discount.`,
  };
  return Object.freeze(MEAL_PLAN_PRICING_FLAGS.filter((flag) => present.has(flag)).map((flag) => Object.freeze({
    flag,
    tone: ATTENTION_PRICING_FLAGS.includes(flag) ? "warning" : "info",
    message: messages[flag],
    link: flag === "cost_missing" && !order ? Object.freeze({ to: MENU_NO_COST_FILTER_PATH, label: "Show meals with no cost price" }) : null,
  })));
}

/**
 * Formats a margin for admin display: "32%", "-4.5%", or a reason when it
 * cannot be calculated (no cost price, or a ₦0 price).
 *
 * @param {number|null} marginBps
 * @param {{ costKnown: boolean }} details
 * @returns {string}
 */
export function marginLabel(marginBps, { costKnown }) {
  if (!costKnown) return "Unknown (missing cost price)";
  if (marginBps === null) return "None (price is ₦0)";
  return formatBasisPointsPercent(marginBps);
}
