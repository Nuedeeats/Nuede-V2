import { mealPlanStartDateRange } from "@nuede/domain/meal-plans";

import { formatPlanDate, getAllergyGuidance, isStartDateInRange } from "./mealPlanModel.js";

// Meal-plan checkout readiness. This is a customer-experience guard only: the
// Edge Function reloads the plan and repeats every one of these checks.

export const MEAL_PLAN_ISSUE = Object.freeze({
  noPlan: "meal_plan_missing",
  planUnavailable: "meal_plan_unavailable",
  planSoldOut: "meal_plan_sold_out",
  mealUnavailable: "meal_plan_meal_unavailable",
  startDate: "meal_plan_start_date",
  acknowledgement: "allergy_acknowledgement",
});

/**
 * Returns every condition that blocks ordering the selected plan, each with a
 * `code`, a `message` saying how to fix it, and a `fix` hint the page uses to
 * show the matching control (`plan`, `date` or `acknowledgement`).
 * `plan` is the hydrated public plan for `selection.mealPlanId`, or null.
 * `range` is the Lagos start window (`useStartDateRange`); it is computed
 * from the current time when omitted.
 */
export function getMealPlanCheckoutIssues({ selection, plan, range = null }) {
  if (!selection?.mealPlanId) {
    return Object.freeze([{ code: MEAL_PLAN_ISSUE.noPlan, fix: "plan", message: "Choose a meal plan before checking out." }]);
  }
  if (!plan) {
    return Object.freeze([{ code: MEAL_PLAN_ISSUE.planUnavailable, fix: "plan", message: "This meal plan isn't available to order right now. Please choose another plan." }]);
  }
  const issues = [];
  if (plan.status === "sold_out") {
    issues.push({ code: MEAL_PLAN_ISSUE.planSoldOut, fix: "plan", message: `${plan.name} is sold out right now. Please choose another plan or check back soon.` });
  } else if (plan.status !== "available" || plan.priceKobo === null || !plan.isComplete) {
    issues.push({ code: MEAL_PLAN_ISSUE.planUnavailable, fix: "plan", message: `${plan.name} isn't available to order right now. Please choose another plan.` });
  } else if (plan.mealProblems.length) {
    issues.push({ code: MEAL_PLAN_ISSUE.mealUnavailable, fix: "plan", message: `One of the meals in ${plan.name} is currently unavailable, so the plan can't be ordered right now. Please choose another plan or check back soon.` });
  }
  const startWindow = range ?? mealPlanStartDateRange(new Date());
  if (!isStartDateInRange(selection.startDate, startWindow)) {
    const { min, max } = startWindow;
    issues.push({ code: MEAL_PLAN_ISSUE.startDate, fix: "date", message: `Choose a start date from ${formatPlanDate(min)} to ${formatPlanDate(max)}.` });
  }
  const guidance = getAllergyGuidance(plan, selection);
  if (guidance.required && selection.allergyAcknowledged !== true) {
    issues.push({ code: MEAL_PLAN_ISSUE.acknowledgement, fix: "acknowledgement", message: "Read the allergy guidance for this plan and tick the box to continue." });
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
