import { ALLERGENS, OTHER_ALLERGIES_MAX_LENGTH } from "@nuede/validation/meal-plans";

import { TextInput } from "../../../components/ui/FormControls.jsx";
import { allergyFieldsHelp } from "../config/mealPlanCopy.js";
import { setDraftNone, setDraftOther, toggleDraftAllergen } from "../utils/allergyDraft.js";

/** Renders one 44px checkbox card with a visible label. */
function AllergyOption({ id, checked, onChange, children }) {
  return (
    <label htmlFor={id} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-sm transition-colors ${checked ? "border-brand-700 bg-brand-100" : "border-line bg-surface hover:border-brand-700"}`}>
      <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-4 shrink-0 accent-brand-700" />
      <span className="font-semibold text-brand-950">{children}</span>
    </label>
  );
}

/**
 * Renders the allergy question: "No allergies" (clears everything else), the
 * nine shared allergens and an "Other allergies" option that reveals a text
 * field. Fully controlled: `value` is allergy form state from `allergyDraft.js`
 * and every change is reported through `onChange`. Pass `labelledBy` when a
 * visible heading already names the group; otherwise `legend` is shown.
 * `note` (optional) is shown under the help text, for example the kitchen
 * cross-contact note on the plan page.
 */
export function AllergyFields({ idPrefix, value, onChange, legend = "Do you have any food allergies?", labelledBy, compact = false, note = "" }) {
  return (
    <fieldset aria-labelledby={labelledBy} aria-describedby={note ? `${idPrefix}-help ${idPrefix}-note` : `${idPrefix}-help`}>
      {labelledBy ? null : <legend className="font-semibold text-brand-950">{legend}</legend>}
      <p id={`${idPrefix}-help`} className="mt-1 text-sm leading-6 text-muted">{allergyFieldsHelp}</p>
      {note ? <p id={`${idPrefix}-note`} className="mt-2 rounded-control bg-amber-50 p-3 text-xs leading-5 text-brand-950">{note}</p> : null}
      <div className={`mt-3 grid gap-2 ${compact ? "" : "sm:grid-cols-2"}`}>
        <AllergyOption id={`${idPrefix}-none`} checked={value.none} onChange={(checked) => onChange(setDraftNone(value, checked))}>No allergies</AllergyOption>
        {ALLERGENS.map(({ key, label }) => (
          <AllergyOption key={key} id={`${idPrefix}-${key}`} checked={value.allergies.includes(key)} onChange={(checked) => onChange(toggleDraftAllergen(value, key, checked))}>{label}</AllergyOption>
        ))}
        <AllergyOption id={`${idPrefix}-other`} checked={value.otherSelected} onChange={(checked) => onChange(setDraftOther(value, checked))}>Other allergies</AllergyOption>
      </div>
      {value.otherSelected ? (
        <TextInput
          id={`${idPrefix}-other-text`}
          fieldClassName="mt-3"
          label="Your other allergies"
          help="We can't check these against our meals automatically, so we'll show you guidance before you order."
          maxLength={OTHER_ALLERGIES_MAX_LENGTH}
          value={value.otherAllergies}
          onChange={(event) => onChange({ ...value, otherAllergies: event.target.value })}
        />
      ) : null}
    </fieldset>
  );
}
