import { DIETITIAN_PHONE } from "@nuede/validation/meal-plans";
import { AlertTriangle } from "lucide-react";
import { useId } from "react";

import { DIETITIAN_TEL_HREF, joinLabels } from "../utils/mealPlanModel.js";

/**
 * Renders the required allergy guidance for one plan when `guidance.required`
 * (see `getAllergyGuidance`), or nothing. It names the conflicting allergens
 * and/or explains that "other" allergies can't be checked, gives the
 * dietitian's number, and requires an acknowledgement tick. The server
 * refuses the order without that tick (ALLERGY_ACKNOWLEDGEMENT_REQUIRED).
 */
export function AllergyGuidance({ guidance, planName, acknowledged, onAcknowledgedChange, error = "", checkboxId, headingLevel = 2 }) {
  const titleId = useId();
  const generatedCheckboxId = useId();
  const inputId = checkboxId || generatedCheckboxId;
  if (!guidance?.required) return null;
  const Heading = `h${headingLevel}`;
  return (
    <section className="rounded-card border border-red-200 bg-red-50 p-5" aria-labelledby={titleId}>
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden="true" />
        <div className="min-w-0 space-y-3 text-sm leading-6 text-brand-950">
          <Heading id={titleId} className="font-semibold text-danger">Allergy guidance</Heading>
          {guidance.conflictLabels.length ? (
            <p><strong>{planName} contains {joinLabels(guidance.conflictLabels)}</strong>, which you told us you're allergic to. Plans are fixed, so these meals can't be swapped.</p>
          ) : null}
          {guidance.otherAllergies ? (
            <p>You also told us about other allergies (“{guidance.otherAllergies}”). Nuede can't automatically check these against this plan's meals.</p>
          ) : null}
          <p>Before ordering, please speak with our dietitian on <a className="font-semibold text-brand-700 underline underline-offset-4" href={DIETITIAN_TEL_HREF}>{DIETITIAN_PHONE}</a>. We'll show your allergies to our kitchen on this order.</p>
          <div className="flex items-start gap-3 rounded-control bg-surface p-3">
            <input
              id={inputId}
              type="checkbox"
              className="mt-1 size-4 shrink-0 accent-brand-700"
              checked={acknowledged}
              required
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${inputId}-error` : undefined}
              onChange={(event) => onAcknowledgedChange(event.target.checked)}
            />
            <label htmlFor={inputId} className="min-h-11 font-semibold text-brand-950">I've read this allergy guidance and want to continue with {planName}.</label>
          </div>
          {error ? <p id={`${inputId}-error`} className="font-semibold text-danger">{error}</p> : null}
        </div>
      </div>
    </section>
  );
}
