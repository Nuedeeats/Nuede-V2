import { formatNutritionValue } from "@nuede/domain/nutrition";
import { mealPlanScheduleSchema, MEAL_PLAN_MAX_DAYS, MEAL_SLOTS } from "@nuede/validation/meal-plans";
import { AlertTriangle, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { StatusBadge } from "../../../components/ui/AdminPrimitives.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { Dialog } from "../../../components/ui/Dialog.jsx";
import { CheckboxField, SelectInput } from "../../../components/ui/FormControls.jsx";
import { AllergenChips, UnconfirmedAllergensBadge } from "../../catalog/components/AllergenChips.jsx";
import {
  buildScheduleGrid,
  copyDayOneToEveryDay,
  createScheduleDraft,
  draftItems,
  initialVariantId,
  isDraftChanged,
  mealChoiceGroups,
  mealPlanErrorMessage,
  mealStatusLabel,
  missingOptionProblems,
  planAllergens,
  planNutrition,
  reshapeDraft,
  scheduleCompletion,
  setDraftCell,
  slotLabel,
} from "../utils/mealPlanAdminModel.js";

const dayOptions = Array.from({ length: MEAL_PLAN_MAX_DAYS }, (_, index) => index + 1);

/** Formats a nutrition record as "kcal · protein" for compact cells and totals. */
function energyAndProtein(nutrition) {
  return `${formatNutritionValue("calories", nutrition.calories)} · ${formatNutritionValue("proteinG", nutrition.proteinG, { includeLabel: true })}`;
}

/** Mounts the schedule editor only while open so each plan starts from its saved schedule. */
export function MealPlanScheduleDialog(props) {
  return props.open && props.plan ? <MealPlanScheduleDialogContent {...props} /> : null;
}

/** Renders one day × slot cell: meal picker, option picker and the meal's facts. */
function ScheduleCell({ cell, catalog, mealGroups, disabled, onChange }) {
  const product = cell.item ? catalog.get(cell.item.productId) : null;
  const meal = cell.meal;
  const dayContext = <span className="sr-only">, day {cell.dayNumber}</span>;
  return <div className="grid content-start gap-3 rounded-control border border-line p-3">
    <SelectInput label={<>{slotLabel(cell.mealSlot)}{dayContext}</>} value={cell.item?.productId || ""} disabled={disabled} onChange={(event) => {
      const next = catalog.get(event.target.value);
      onChange(next ? { productId: next.id, variantId: initialVariantId(next) } : null);
    }}>
      <option value="">No meal</option>
      {mealGroups.map((group) => <optgroup key={group.name} label={group.name}>{group.meals.map((option) => <option key={option.id} value={option.id}>{option.name}{option.status === "available" ? "" : ` (${mealStatusLabel(option.status)})`}</option>)}</optgroup>)}
    </SelectInput>
    {product?.product_type === "grouped" ? <SelectInput label={<>Option for {slotLabel(cell.mealSlot).toLowerCase()}{dayContext}</>} required value={cell.item.variantId || ""} disabled={disabled} error={cell.item.variantId ? undefined : "Choose an option."} onChange={(event) => onChange({ productId: product.id, variantId: event.target.value || null })}>
      <option value="">Choose an option</option>
      {(product.product_variants || []).map((variant) => <option key={variant.id} value={variant.id}>{variant.name}{variant.status === "available" ? "" : ` (${mealStatusLabel(variant.status)})`}</option>)}
    </SelectInput> : null}
    {meal ? <div className="grid gap-2 text-xs">
      <p className="text-muted">{energyAndProtein(meal.nutrition)}</p>
      <AllergenChips allergens={meal.allergens} label={`${meal.name} contains`} emptyLabel={meal.allergensConfirmed ? "No listed allergens" : ""} />
      <div className="flex flex-wrap gap-1">
        {meal.problem ? <StatusBadge tone="warning">{meal.problem}</StatusBadge> : null}
        {!meal.allergensConfirmed && product ? <UnconfirmedAllergensBadge /> : null}
      </div>
    </div> : null}
  </div>;
}

/**
 * Edits a plan's length, included slots and the meal in every day × slot cell,
 * with live per-day totals, average nutrition and derived allergens. Saves the
 * whole schedule in one `save_meal_plan_schedule` call and warns before
 * discarding unsaved changes.
 */
function MealPlanScheduleDialogContent({ open, onClose, plan, products, catalog, mutation, onSaved }) {
  const [initial] = useState(() => createScheduleDraft(plan));
  const [draft, setDraft] = useState(initial);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState("");
  const busy = mutation.isPending;
  const changed = isDraftChanged(initial, draft);
  const items = draftItems(draft);
  const shape = { durationDays: draft.durationDays, includedSlots: draft.includedSlots, items };
  const grid = buildScheduleGrid(shape, catalog);
  const average = planNutrition(shape, catalog).averageDaily;
  const allergens = planAllergens(shape, catalog);
  const completion = scheduleCompletion(shape);
  // Archived meals stay selectable only while the saved schedule uses them.
  const mealGroups = useMemo(() => mealChoiceGroups(products, plan.items.map((item) => item.productId)), [products, plan.items]);

  // Leaving the page would lose the draft too, so ask the browser to confirm.
  useEffect(() => {
    if (!changed) return undefined;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const update = (next) => { setDraft(next); setError(""); setConfirmDiscard(false); };
  const requestClose = () => {
    if (busy) return;
    if (changed && !confirmDiscard) { setConfirmDiscard(true); return; }
    onClose();
  };
  const toggleSlot = (key, checked) => {
    const next = checked ? [...draft.includedSlots, key] : draft.includedSlots.filter((slot) => slot !== key);
    if (next.length) update(reshapeDraft(draft, { includedSlots: next }));
  };

  const save = async () => {
    const problems = missingOptionProblems(items, catalog);
    const parsed = mealPlanScheduleSchema.safeParse(shape);
    if (problems.length || !parsed.success) {
      setError(problems[0] || parsed.error.issues[0]?.message || "Check the schedule and try again.");
      return;
    }
    try {
      const saved = await mutation.mutateAsync({ id: plan.id, ...parsed.data });
      onSaved(saved);
      onClose();
    } catch (saveError) {
      setError(mealPlanErrorMessage(saveError));
    }
  };

  return <Dialog open={open} size="wide" onClose={requestClose} title={`Edit ${plan.name} meals`} description="Choose the plan length and meal slots, then one fixed meal for every day and slot. Customers cannot swap meals." footer={<>
    {confirmDiscard ? <p className="mr-auto flex items-center gap-2 text-sm font-semibold text-warning" role="alert"><AlertTriangle className="size-4" aria-hidden="true" />You have unsaved changes. Close again to discard them.</p> : null}
    <Button variant="ghost" onClick={requestClose} disabled={busy}>{confirmDiscard ? "Discard changes" : "Cancel"}</Button>
    <Button onClick={save} busy={busy} disabled={!changed}>Save meals</Button>
  </>}>
    <div className="grid gap-6">
      <section className="grid gap-4 rounded-card border border-line bg-canvas p-4 sm:grid-cols-[12rem_minmax(0,1fr)]" aria-label="Plan shape">
        <SelectInput label="Plan length" value={String(draft.durationDays)} disabled={busy} onChange={(event) => update(reshapeDraft(draft, { durationDays: Number(event.target.value) }))}>
          {dayOptions.map((days) => <option key={days} value={days}>{days} day{days === 1 ? "" : "s"}</option>)}
        </SelectInput>
        <fieldset className="grid gap-1" disabled={busy}>
          <legend className="text-sm font-semibold text-brand-950">Included meal slots</legend>
          <div className="flex flex-wrap gap-x-5">{MEAL_SLOTS.map(({ key, label }) => {
            const checked = draft.includedSlots.includes(key);
            return <div key={key} className="flex min-h-11 items-center"><CheckboxField id={`schedule-slot-${key}`} label={label} checked={checked} disabled={checked && draft.includedSlots.length === 1} onChange={(event) => toggleSlot(key, event.target.checked)} /></div>;
          })}</div>
        </fieldset>
      </section>

      <section className="grid gap-3 rounded-card border border-line p-4" aria-labelledby="schedule-summary-heading" aria-live="polite">
        <h3 id="schedule-summary-heading" className="font-semibold text-brand-950">Plan summary</h3>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Meals filled</dt><dd className="font-semibold">{completion.filled} / {completion.expected}</dd></div>
          <div><dt className="text-xs text-muted">Average kcal / day</dt><dd className="font-semibold">{formatNutritionValue("calories", average.calories)}</dd></div>
          <div><dt className="text-xs text-muted">Average protein / day</dt><dd className="font-semibold">{formatNutritionValue("proteinG", average.proteinG)}</dd></div>
          <div><dt className="text-xs text-muted">Average carbs · fat / day</dt><dd className="font-semibold">{formatNutritionValue("carbohydratesG", average.carbohydratesG)} · {formatNutritionValue("fatG", average.fatG)}</dd></div>
        </dl>
        <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-brand-950">Plan contains:</span><AllergenChips allergens={allergens} label="Plan allergens" emptyLabel={completion.filled ? "No listed allergens" : "No meals yet"} /></div>
        {average.status === "partial" ? <p className="text-xs text-muted">Some meals have missing nutrition, so averages include known values only.</p> : null}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Hidden, archived, sold-out or unpriced meals are marked; customers cannot order a plan that contains one.</p>
        <Button variant="secondary" size="small" disabled={busy || draft.durationDays === 1} onClick={() => update(copyDayOneToEveryDay(draft))}><Copy className="size-3.5" aria-hidden="true" />Copy day 1 to every day</Button>
      </div>

      <ol className="grid gap-4">{grid.map((day) => <li key={day.dayNumber}>
        <section className="rounded-card border border-line p-4" aria-labelledby={`schedule-day-${day.dayNumber}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id={`schedule-day-${day.dayNumber}`} className="font-semibold text-brand-950">Day {day.dayNumber}</h3>
            <p className="text-sm text-muted">Day total: {energyAndProtein(day.nutrition)}</p>
          </div>
          <div className={`mt-3 grid gap-3 sm:grid-cols-2 ${day.cells.length > 2 ? "xl:grid-cols-4" : ""}`}>
            {day.cells.map((cell) => <ScheduleCell key={cell.key} cell={cell} catalog={catalog} mealGroups={mealGroups} disabled={busy} onChange={(next) => update(setDraftCell(draft, cell.dayNumber, cell.mealSlot, next))} />)}
          </div>
        </section>
      </li>)}</ol>

      {error ? <p className="rounded-control bg-red-50 p-3 text-sm text-danger" role="alert">{error}</p> : null}
    </div>
  </Dialog>;
}
