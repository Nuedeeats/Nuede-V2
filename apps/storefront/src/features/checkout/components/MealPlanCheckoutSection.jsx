import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";

import { mealPlanPath, storefrontPaths } from "../../../app/routePaths.js";
import { Button } from "../../../components/ui/Button.jsx";
import { Card } from "../../../components/ui/Surface.jsx";
import { AllergyGuidance } from "../../meal-plans/components/AllergyGuidance.jsx";
import { StartDateField } from "../../meal-plans/components/StartDateField.jsx";
import { getAllergyGuidance } from "../../meal-plans/utils/mealPlanModel.js";

/**
 * Renders the meal-plan part of checkout: every blocking issue with how to fix
 * it, the start-date picker (always editable, required when the saved date has
 * expired), and the allergy guidance with its acknowledgement tick when the
 * guidance rule applies. Changes are saved to the meal-plan selection.
 */
export function MealPlanCheckoutSection({ plan, selection, issues, range, disabled, onStartDateChange, onAcknowledgedChange }) {
  const guidance = getAllergyGuidance(plan, selection);
  const dateIssue = issues.find((issue) => issue.fix === "date");
  const planIssues = issues.filter((issue) => issue.fix === "plan");
  return (
    <Card as="section" className="grid gap-5 p-5 sm:p-6" aria-labelledby="checkout-meal-plan-title">
      <div>
        <h2 id="checkout-meal-plan-title" className="font-display text-2xl text-brand-950">Your meal plan</h2>
        <p className="mt-1 text-sm text-muted">{plan.name} · {plan.shapeLabel}</p>
      </div>
      {issues.length ? (
        <div className="rounded-control border border-red-200 bg-red-50 p-4" role="alert" aria-labelledby="checkout-meal-plan-issues-title">
          <h3 id="checkout-meal-plan-issues-title" className="flex items-center gap-2 font-semibold text-danger"><AlertTriangle className="size-4" aria-hidden="true" />Before you can order</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-danger">{issues.map((issue) => <li key={issue.code}>{issue.message}</li>)}</ul>
          {planIssues.length ? <div className="mt-3 flex flex-wrap gap-3"><Button to={storefrontPaths.mealPlans} variant="secondary" size="small">Choose another plan</Button></div> : null}
        </div>
      ) : null}
      <fieldset disabled={disabled} className="grid gap-5">
        <legend className="sr-only">Meal-plan start date and allergy guidance</legend>
        <StartDateField id="checkout-meal-plan-start-date" range={range} value={selection.startDate} error={dateIssue ? dateIssue.message : ""} onChange={onStartDateChange} />
        <AllergyGuidance guidance={guidance} planName={plan.name} acknowledged={selection.allergyAcknowledged} checkboxId="checkout-allergy-acknowledgement" onAcknowledgedChange={onAcknowledgedChange} headingLevel={3} />
      </fieldset>
      <p className="text-sm text-muted">Need to change your allergy answers? <Link className="font-semibold text-brand-700 underline underline-offset-4" to={mealPlanPath(plan.slug)}>Return to {plan.name}</Link>.</p>
    </Card>
  );
}
