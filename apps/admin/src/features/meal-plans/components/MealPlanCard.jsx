import { formatNutritionValue } from "@nuede/domain/nutrition";
import { AlertTriangle, CalendarRange, ImageOff, Pencil, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";

import { Panel, StatusBadge } from "../../../components/ui/AdminPrimitives.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { catalogImageUrl } from "../../catalog/api/imageApi.js";
import { AllergenChips } from "../../catalog/components/AllergenChips.jsx";
import { goalLabel, MEAL_PLAN_STATUS_LABELS, planStatusActions, slotLabel } from "../utils/mealPlanAdminModel.js";
import { MealPlanPricingSummary } from "./MealPlanPricingSummary.jsx";

const statusTones = { available: "success", sold_out: "warning", hidden: "neutral" };

/** Renders the plan image or a consistent placeholder. */
function PlanImage({ path }) {
  const [failed, setFailed] = useState(false);
  return <div className="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-control border border-line bg-canvas sm:w-36">{path && !failed ? <img src={catalogImageUrl(path)} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : <ImageOff className="size-5 text-muted" aria-hidden="true" />}</div>;
}

/**
 * Renders one fixed meal plan with its shape, goals, schedule progress,
 * derived allergens, average nutrition, calculated pricing preview (Meal Plan
 * v2: no fixed price), publish readiness and actions. Publish and sold-out
 * actions stay disabled, with the reasons listed, until ready.
 */
export function MealPlanCard({ plan, summary, pending = false, pricingLoading = false, onEditDetails, onEditMeals, onAllergyCheck, onStatusChange }) {
  const reasonsId = useId();
  const { readiness, warnings, allergens, nutrition, pricing } = summary;
  const actions = planStatusActions(plan, readiness);
  const blocked = !readiness.ready;
  const average = nutrition.averageDaily;

  return <Panel as="article" className="grid gap-4 p-5" aria-labelledby={`${reasonsId}-title`}>
    <div className="flex flex-col gap-4 sm:flex-row">
      <PlanImage path={plan.imagePath} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${reasonsId}-title`} className="font-display text-2xl text-brand-950">{plan.name}</h2>
          <StatusBadge tone={statusTones[plan.status]}>{MEAL_PLAN_STATUS_LABELS[plan.status] || plan.status}</StatusBadge>
        </div>
        <p className="mt-1 font-mono text-xs text-muted">/meal-plans/{plan.slug}</p>
        {plan.tagline ? <p className="mt-2 text-sm text-muted">{plan.tagline}</p> : null}
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-muted">Length</dt><dd className="font-semibold text-brand-950">{plan.durationDays} day{plan.durationDays === 1 ? "" : "s"}</dd></div>
          <div><dt className="text-xs text-muted">Meals filled</dt><dd className="font-semibold text-brand-950">{readiness.filled} / {readiness.expected}</dd></div>
          <div><dt className="text-xs text-muted">Average per day</dt><dd className="font-semibold text-brand-950">{formatNutritionValue("calories", average.calories)} · {formatNutritionValue("proteinG", average.proteinG, { includeLabel: true })}</dd></div>
        </dl>
      </div>
    </div>
    <div className="grid gap-2 text-sm">
      <p><span className="font-semibold text-brand-950">Slots:</span> <span className="text-muted">{plan.includedSlots.map(slotLabel).join(", ")}</span></p>
      <p><span className="font-semibold text-brand-950">Goals:</span> <span className="text-muted">{plan.goalKeys.length ? plan.goalKeys.map(goalLabel).join(", ") : "No goals chosen"}</span></p>
      <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-brand-950">Contains:</span><AllergenChips allergens={allergens} label={`${plan.name} contains`} emptyLabel={readiness.filled ? "No listed allergens" : "No meals yet"} /></div>
    </div>

    <MealPlanPricingSummary pricing={pricing} loading={pricingLoading} />

    {warnings.length ?<div className="rounded-control border border-warning/40 bg-amber-50 p-3 text-sm text-warning" role="status">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4" aria-hidden="true" />Customers can see this plan, but:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
    </div> : null}

    {blocked && plan.status !== "available" ? <div id={reasonsId} className="rounded-control border border-line bg-canvas p-3 text-sm">
      <p className="font-semibold text-brand-950">Before publishing</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{readiness.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    </div> : null}

    <div className="flex flex-wrap gap-2 border-t border-line pt-4">
      <Button size="small" variant="secondary" onClick={() => onEditDetails(plan)}><Pencil className="size-3.5" aria-hidden="true" />Edit details</Button>
      <Button size="small" variant="secondary" onClick={() => onEditMeals(plan)}><CalendarRange className="size-3.5" aria-hidden="true" />Edit meals</Button>
      <Button size="small" variant="secondary" onClick={() => onAllergyCheck(plan)}><ShieldCheck className="size-3.5" aria-hidden="true" />Allergy check</Button>
      {actions.map((action) => <Button key={action.action} size="small" variant={action.action === "publish" ? "primary" : "ghost"} disabled={action.disabled || pending} busy={pending && !action.disabled} aria-describedby={action.disabled && blocked && plan.status !== "available" ? reasonsId : undefined} onClick={() => onStatusChange(plan, action)}>{action.label}</Button>)}
    </div>
  </Panel>;
}
