import { mealPlanStartDateRange } from "@nuede/domain/meal-plans";

import { formatPlanDate, getAllergyGuidance, isStartDateInRange } from "./mealPlanModel.js";
import { QUOTE_STATUS, unresolvedMessageWithContact } from "./mealPlanQuoteModel.js";

// Meal-plan checkout readiness. This is a customer-experience guard only: the
// Edge Function reloads the plan and repeats every one of these checks.

export const MEAL_PLAN_ISSUE = Object.freeze({
  noPlan: "meal_plan_missing",
  planUnavailable: "meal_plan_unavailable",
  planSoldOut: "meal_plan_sold_out",
  mealUnavailable: "meal_plan_meal_unavailable",
  startDate: "meal_plan_start_date",
  acknowledgement: "allergy_acknowledgement",
  // Meal Plan v2 (Cycle 10): server-quote states.
  quoteUnavailable: "meal_plan_quote_unavailable",
  noSafeAlternative: "meal_plan_no_safe_alternative",
  quoteChanged: "meal_plan_quote_changed",
});

/** Maps a per-plan quote error code to a checkout issue. */
function quoteErrorIssue(code, plan) {
  if (code === "MEAL_PLAN_NOT_AVAILABLE") return { code: MEAL_PLAN_ISSUE.planUnavailable, fix: "plan", message: `${plan.name} isn't available to order right now. Please choose another plan.` };
  if (code === "MEAL_PLAN_MEAL_UNAVAILABLE") return { code: MEAL_PLAN_ISSUE.mealUnavailable, fix: "plan", message: `One of the meals in ${plan.name} is currently unavailable, so the plan can't be ordered right now. Please choose another plan or check back soon.` };
  return { code: MEAL_PLAN_ISSUE.quoteUnavailable, fix: "retry", message: "We couldn't check this plan's meals and price. Please try again." };
}

/**
 * Returns every condition that blocks ordering the selected plan, each with a
 * `code`, a `message` saying how to fix it, and a `fix` hint the page uses to
 * show the matching control (`plan`, `date` or `acknowledgement`).
 * `plan` is the hydrated public plan for `selection.mealPlanId`, or null.
 * `range` is the Lagos start window (`useStartDateRange`); it is computed
 * from the current time when omitted.
 *
 * Meal Plan v2: `quote` is the state of the server quote for this plan and
 * the selected allergies (`useMealPlanCheckoutQuote`): `{ status: "loading" }`,
 * `{ status: "error", code }`, `{ status: "ok", quote }` or
 * `{ status: "changed", quote }` (the meals or price changed and the customer
 * must confirm again). A quote with unresolved slots blocks ordering and
 * names the slots and the dietitian's number. When `quote` is omitted no
 * quote checks are made. The acknowledgement tick is needed only for "other
 * allergies" (A9); selected allergens are swapped out, never acknowledged.
 */
export function getMealPlanCheckoutIssues({ selection, plan, range = null, quote = null }) {
  if (!selection?.mealPlanId) {
    return Object.freeze([{ code: MEAL_PLAN_ISSUE.noPlan, fix: "plan", message: "Choose a meal plan before checking out." }]);
  }
  if (!plan) {
    return Object.freeze([{ code: MEAL_PLAN_ISSUE.planUnavailable, fix: "plan", message: "This meal plan isn't available to order right now. Please choose another plan." }]);
  }
  const issues = [];
  if (plan.status === "sold_out") {
    issues.push({ code: MEAL_PLAN_ISSUE.planSoldOut, fix: "plan", message: `${plan.name} is sold out right now. Please choose another plan or check back soon.` });
  } else if (plan.status !== "available" || !plan.isComplete) {
    issues.push({ code: MEAL_PLAN_ISSUE.planUnavailable, fix: "plan", message: `${plan.name} isn't available to order right now. Please choose another plan.` });
  } else if (plan.mealProblems.length) {
    issues.push({ code: MEAL_PLAN_ISSUE.mealUnavailable, fix: "plan", message: `One of the meals in ${plan.name} is currently unavailable, so the plan can't be ordered right now. Please choose another plan or check back soon.` });
  }
  const startWindow = range ?? mealPlanStartDateRange(new Date());
  if (!isStartDateInRange(selection.startDate, startWindow)) {
    const { min, max } = startWindow;
    issues.push({ code: MEAL_PLAN_ISSUE.startDate, fix: "date", message: `Choose a start date from ${formatPlanDate(min)} to ${formatPlanDate(max)}.` });
  }
  if (quote?.status === QUOTE_STATUS.error && !issues.some((issue) => issue.fix === "plan")) {
    issues.push(quoteErrorIssue(quote.code, plan));
  } else if ((quote?.status === QUOTE_STATUS.ok || quote?.status === "changed") && quote.quote.unresolved.length) {
    issues.push({ code: MEAL_PLAN_ISSUE.noSafeAlternative, fix: "plan", message: unresolvedMessageWithContact(quote.quote.unresolved) });
  } else if (quote?.status === "changed") {
    issues.push({ code: MEAL_PLAN_ISSUE.quoteChanged, fix: "quote", message: "Your plan's meals or price changed. Review the update and confirm it to continue." });
  }
  const guidance = getAllergyGuidance(plan, selection);
  if (guidance.required && selection.allergyAcknowledged !== true) {
    issues.push({ code: MEAL_PLAN_ISSUE.acknowledgement, fix: "acknowledgement", message: "Read the guidance about your other allergies and tick the box to continue." });
  }
  return Object.freeze(issues.map((issue) => Object.freeze(issue)));
}

/** Returns the preferences object sent with a meal-plan order (answers only). */
export function selectionPreferences(selection) {
  return {
    goal: selection.goal ?? null,
    allergies: [...(selection.allergies ?? [])],
    otherAllergies: String(selection.otherAllergies ?? "").trim(),
    allergyAcknowledged: selection.allergyAcknowledged === true,
  };
}
