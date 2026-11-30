import { ArrowRight } from "lucide-react";

import { mealPlanPath } from "../../../app/routePaths.js";
import { Button } from "../../../components/ui/Button.jsx";
import { allergenLabelList, goalLabel, needsDietitian } from "../utils/mealPlanModel.js";
import { DietitianConsultation } from "./DietitianConsultation.jsx";
import { PlanListPrice } from "./PlanPrice.jsx";

/** Summarizes the customer's saved answers in one line. */
function answersSummary({ goal, allergies, otherAllergies }) {
  const declared = [...allergenLabelList(allergies), ...(otherAllergies ? [`Other: ${otherAllergies}`] : [])];
  return [goal ? `Goal: ${goalLabel(goal)}` : "No goal chosen", declared.length ? `Allergies: ${declared.join(", ")}` : "No allergies declared"].join(" · ");
}

/**
 * Renders the quiz result. It highlights the recommended plan and its reason
 * (including "Adjusted for your allergies (N meals swapped)"), or, when no
 * plan can be made safe for the declared allergens, shows the dietitian
 * guidance and no recommendation. Meal Plan v2: the price is the server
 * quote's (`priceEntry`, quoted with no allergies), so it is shown only when
 * the recommended plan needs no swaps; otherwise the plan page shows the
 * price after swaps. `headingRef` receives focus after the quiz.
 */
export function PlanRecommendation({ result, answers, onChangeAnswers, headingRef, priceEntry, onRetryPrice }) {
  const plan = result.recommended;
  const dietitian = needsDietitian(result);
  const swaps = plan ? result.resolutionById?.get(plan.id)?.substitutionCount ?? 0 : 0;
  let title = "Our recommendation for you";
  if (dietitian) title = "We can't make a plan safe for your allergies";
  else if (!plan) title = "No plan is available to order right now";
  return (
    <section className="rounded-card border border-line bg-surface p-6 sm:p-12" aria-labelledby="meal-plan-recommendation-title">
      <p className="eyebrow text-brand-700">Your result</p>
      <h2 id="meal-plan-recommendation-title" ref={headingRef} tabIndex="-1" className="mt-5 font-display text-display-sm text-brand-950 outline-none">{title}</h2>
      <p className="mt-4 text-sm leading-7 text-muted">{answersSummary(answers)}</p>
      {plan ? (
        <div className="mt-8 rounded-card border border-brand-700 bg-brand-100 p-6 sm:p-8">
          <p className="eyebrow text-brand-700">Recommended plan</p>
          <h3 className="mt-3 font-display text-[1.75rem] leading-tight text-brand-950">{plan.name}</h3>
          <p className="mt-2 text-sm font-semibold text-brand-950">{result.reason}</p>
          <p className="mt-2 text-sm text-brand-950">{plan.shapeLabel}</p>
          <p className="mt-1 flex flex-wrap items-baseline gap-2 text-sm text-brand-950">{swaps > 0 ? "Your price after swaps is shown on the plan page." : <>Price: {priceEntry ? <PlanListPrice entry={priceEntry} onRetry={onRetryPrice} planName={plan.name} /> : null}</>}</p>
          <Button to={mealPlanPath(plan.slug)} className="mt-4">View {plan.name}<ArrowRight className="size-4" aria-hidden="true" /></Button>
        </div>
      ) : null}
      {dietitian ? <DietitianConsultation allPlansConflict className="mt-5" /> : null}
      {!plan && !dietitian ? <p className="mt-5 text-sm leading-6 text-muted">Our plans are being restocked. You can still look at every plan below, or order individual meals from the menu.</p> : null}
      <div className="mt-5 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={onChangeAnswers}>Change answers</Button>
        <a href="#all-plans" className="label-caps inline-flex min-h-11 items-center px-2 text-micro font-medium text-brand-700 underline underline-offset-[6px] transition-colors hover:text-brand-950">See all plans</a>
      </div>
    </section>
  );
}
