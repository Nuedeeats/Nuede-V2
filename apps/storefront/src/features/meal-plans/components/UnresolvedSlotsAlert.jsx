import { DIETITIAN_PHONE } from "@nuede/validation/meal-plans";
import { AlertTriangle } from "lucide-react";

import { DIETITIAN_TEL_HREF } from "../utils/mealPlanModel.js";
import { unresolvedMessage } from "../utils/mealPlanQuoteModel.js";

/**
 * Renders the blocking alert for slots that can't be made safe for the
 * customer's selected allergens, using the existing danger alert pattern
 * (text and an icon, never colour alone) and the dietitian's number.
 * Renders nothing when every slot is resolved.
 */
export function UnresolvedSlotsAlert({ unresolved = [], id, className = "" }) {
  if (!unresolved.length) return null;
  return (
    <div id={id} className={`flex gap-2 rounded-control border border-red-200 bg-red-50 p-3 text-sm leading-6 text-danger ${className}`} role="alert">
      <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />
      <p>
        <strong>{unresolvedMessage(unresolved)}</strong>{" "}
        Please speak to our dietitian on <a className="font-semibold underline underline-offset-4" href={DIETITIAN_TEL_HREF}>{DIETITIAN_PHONE}</a>.
      </p>
    </div>
  );
}
