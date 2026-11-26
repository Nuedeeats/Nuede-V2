import { AlertTriangle } from "lucide-react";

import { caloriesAndProtein, formatPlanDate, planDayDate } from "../utils/mealPlanModel.js";

/**
 * Renders a hydrated plan's fixed, read-only menu day by day: each slot's meal,
 * chosen option, calories and protein, plus a daily total. When `startDate`
 * is given, each day also shows its calendar date. Meals that are no longer
 * orderable carry a visible text warning.
 */
export function PlanSchedule({ plan, startDate = null, headingLevel = 3, idPrefix = "plan-day" }) {
  const Heading = `h${headingLevel}`;
  return (
    <ol className="grid gap-4">
      {plan.days.map((day) => {
        const date = planDayDate(startDate, day.dayNumber);
        const headingId = `${idPrefix}-${plan.id}-${day.dayNumber}`;
        return (
          <li key={day.dayNumber}>
            <section className="rounded-control border border-line bg-surface p-4" aria-labelledby={headingId}>
              <Heading id={headingId} className="font-semibold text-brand-950">Day {day.dayNumber}{date ? <span className="font-normal text-muted"> · {formatPlanDate(date, { weekday: "long", day: "numeric", month: "short" })}</span> : null}</Heading>
              {day.meals.length ? (
                <ul className="mt-3 grid gap-3">
                  {day.meals.map((meal) => (
                    <li key={meal.mealSlot} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 text-sm">
                      <span className="font-semibold text-brand-700">{meal.slotLabel}</span>
                      <span className="min-w-0">
                        <span className="block font-semibold text-brand-950">{meal.name}</span>
                        {meal.variantName ? <span className="block text-xs text-muted">{meal.variantName}</span> : null}
                        <span className="block text-xs text-muted">{caloriesAndProtein(meal.nutrition)}</span>
                        {meal.problem ? <span className="mt-1 flex gap-1.5 text-xs text-danger"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{meal.problem}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-3 text-sm text-muted">Meals for this day are being finalized.</p>}
              <p className="mt-3 border-t border-line pt-3 text-xs text-muted"><span className="font-semibold text-brand-950">Day total:</span> {caloriesAndProtein(day.nutrition)}</p>
            </section>
          </li>
        );
      })}
    </ol>
  );
}
