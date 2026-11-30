import { MEAL_SLOTS } from "@nuede/validation/meal-plans";
import { useId } from "react";

import { CheckboxField } from "../../../components/ui/FormControls.jsx";
import { toggleMealSlot } from "../utils/mealCostUtils.js";

/**
 * Renders the Meal Plan v2 "Can be swapped into" checkboxes for a standard or
 * grouped meal. Options inherit their meal's slots. Calls `onChange(slots)`
 * with the keys in breakfast → snack order.
 */
export function MealSlotFields({ mealSlots = [], onChange, disabled = false, idPrefix, error }) {
  const generatedId = useId();
  const prefix = idPrefix || generatedId;
  const helpId = `${prefix}-meal-slots-help`;
  const selected = new Set(mealSlots);

  return <fieldset className="grid gap-4 rounded-card border border-line p-4" aria-describedby={helpId} disabled={disabled}>
    <legend className="px-1 font-semibold text-brand-950">Can be swapped into</legend>
    <p id={helpId} className="-mt-2 text-sm text-muted">Used when a customer&apos;s allergies require a swap. Leave empty if this meal should never be used as a replacement.</p>
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-4">
      {MEAL_SLOTS.map(({ key, label }) => <div key={key} className="flex min-h-11 items-center">
        <CheckboxField id={`${prefix}-meal-slot-${key}`} label={label} checked={selected.has(key)} onChange={(event) => onChange(toggleMealSlot(mealSlots, key, event.target.checked))} />
      </div>)}
    </div>
    {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
  </fieldset>;
}
