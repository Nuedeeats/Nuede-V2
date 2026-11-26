import { ALLERGENS } from "@nuede/validation/meal-plans";
import { useId } from "react";

import { CheckboxField } from "../../../components/ui/FormControls.jsx";
import { toggleAllergen } from "../utils/catalogUtils.js";

/**
 * Renders the allergen checkboxes and the separate "confirmed" tick for one
 * meal or option. Calls `onChange({ allergens, allergensConfirmed })`.
 * Changing any allergen clears the confirmation, so an edited list is never
 * treated as reviewed until the admin ticks it again.
 */
export function AllergenFields({ allergens = [], allergensConfirmed = false, onChange, disabled = false, idPrefix, help }) {
  const generatedId = useId();
  const prefix = idPrefix || generatedId;
  const helpId = `${prefix}-allergen-help`;
  const selected = new Set(allergens);

  return <fieldset className="grid gap-4 rounded-card border border-line p-4" aria-describedby={helpId} disabled={disabled}>
    <legend className="px-1 font-semibold text-brand-950">Allergens</legend>
    <p id={helpId} className="-mt-2 text-sm text-muted">Leave all allergens unticked only if this meal contains none of them.{help ? ` ${help}` : ""}</p>
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
      {ALLERGENS.map(({ key, label }) => <div key={key} className="flex min-h-11 items-center">
        <CheckboxField id={`${prefix}-allergen-${key}`} label={label} checked={selected.has(key)} onChange={(event) => onChange({ allergens: toggleAllergen(allergens, key, event.target.checked), allergensConfirmed: false })} />
      </div>)}
    </div>
    <div className={`flex min-h-11 items-center rounded-control border p-3 ${allergensConfirmed ? "border-line bg-brand-100" : "border-warning/40 bg-amber-50"}`}>
      <CheckboxField id={`${prefix}-allergens-confirmed`} label="Allergen information confirmed for this meal" help={allergensConfirmed ? "Customers and meal plans can rely on this list." : "Not yet confirmed. Meal plans that use this meal cannot be published."} checked={allergensConfirmed} onChange={(event) => onChange({ allergens, allergensConfirmed: event.target.checked })} />
    </div>
  </fieldset>;
}
