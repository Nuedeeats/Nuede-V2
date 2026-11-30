import { DIETITIAN_PHONE } from "@nuede/validation/meal-plans";
import { PhoneCall } from "lucide-react";
import { useId } from "react";

import { DIETITIAN_TEL_HREF } from "../utils/mealPlanModel.js";

/**
 * Renders the dietitian contact prompt. With `allPlansConflict`, it explains
 * that no plan can be made safe for the declared allergens (Meal Plan v2:
 * every orderable plan has a slot that can't be swapped safely) and asks the
 * customer to call before ordering; otherwise it offers general plan advice.
 */
export function DietitianConsultation({ allPlansConflict = false, className = "" }) {
  const titleId = useId();
  return (
    <section className={`rounded-card border border-brand-700/20 bg-brand-100 p-5 ${className}`} aria-labelledby={titleId}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-950 text-brand-pale-yellow" aria-hidden="true">
          <PhoneCall className="size-5" />
        </span>
        <div>
          <h2 id={titleId} className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
            Speak with our dietitian
          </h2>
          <p className="mt-3 text-sm leading-6 text-brand-950">
            {allPlansConflict
              ? "We can't make any meal plan available right now safe for the allergies you told us about, even with meal swaps. Please call our dietitian before ordering, so we can talk through what's safe for you."
              : "For further consultation on your meal plan, feel free to speak with our dietitian. We’ll be happy to help you choose the plan that best suits your goals and dietary needs."}
          </p>
        </div>
      </div>
      <a
        className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-control bg-brand-950 px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-900"
        href={DIETITIAN_TEL_HREF}
        aria-label={`Call our dietitian at ${DIETITIAN_PHONE}`}
      >
        <PhoneCall className="size-4" aria-hidden="true" />
        {DIETITIAN_PHONE}
      </a>
    </section>
  );
}
