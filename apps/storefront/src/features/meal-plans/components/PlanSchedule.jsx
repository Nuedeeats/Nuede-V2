import { AlertTriangle, ArrowLeftRight } from "lucide-react";

import { caloriesAndProtein, formatPlanDate, planDayDate } from "../utils/mealPlanModel.js";
import { swapLine, unresolvedLine } from "../utils/mealPlanQuoteModel.js";

/**
 * Renders a hydrated plan's menu day by day: each slot's meal, chosen
 * option, calories and protein, plus a daily total. When `startDate` is
 * given, each day also shows its calendar date. Meals that are no longer
 * orderable carry a visible text warning.
 *
 * Meal Plan v2: for a personalised plan (`personalizePlan`), a swapped meal
 * shows a text "Swapped" badge and "Replaces … · contains …"; a slot that
 * can't be made safe for the customer's allergies is marked with a text
 * warning. Status is never shown by colour alone.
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
                    <li key={meal.mealSlot} className={`grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 text-sm ${meal.unresolved ? "rounded-control bg-red-50 p-2 ring-1 ring-red-200" : ""}`}>
                      <span className="font-semibold text-brand-700">{meal.slotLabel}</span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-brand-950">{meal.name}</span>
                          {meal.swap ? <span className="inline-flex min-h-6 items-center gap-1 rounded-full bg-brand-100 px-2.5 text-xs font-semibold text-brand-950 ring-1 ring-brand-700/30"><ArrowLeftRight className="size-3" aria-hidden="true" />Swapped</span> : null}
                        </span>
                        {meal.variantName ? <span className="block text-xs text-muted">{meal.variantName}</span> : null}
                        {meal.swap ? <span className="block text-xs text-brand-950">{swapLine(meal.swap)}</span> : null}
                        <span className="block text-xs text-muted">{caloriesAndProtein(meal.nutrition)}</span>
                        {meal.unresolved ? <span className="mt-1 flex gap-1.5 text-xs font-semibold text-danger"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{unresolvedLine(meal.unresolved)}</span> : null}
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
