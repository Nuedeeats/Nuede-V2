import { ALLERGENS } from "@nuede/validation/meal-plans";
import { ArrowLeftRight, CircleAlert } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/Button.jsx";
import { Dialog } from "../../../components/ui/Dialog.jsx";
import { CheckboxField } from "../../../components/ui/FormControls.jsx";
import { toggleAllergen } from "../../catalog/utils/catalogUtils.js";
import { planAllergyCheck } from "../utils/mealPlanAdminModel.js";
import { PricingBreakdown } from "./MealPlanPricingSummary.jsx";

/** Mounts the allergy check only while open so each opening starts from its chosen allergens. */
export function MealPlanAllergyCheckDialog(props) {
  return props.open && props.plan ? <MealPlanAllergyCheckDialogContent {...props} /> : null;
}

/** Groups the checked schedule rows by day for display. */
function rowsByDay(rows) {
  const days = new Map();
  for (const row of rows) {
    if (!days.has(row.dayNumber)) days.set(row.dayNumber, []);
    days.get(row.dayNumber).push(row);
  }
  return [...days.entries()];
}

/**
 * Lets the admin pick allergens and see the plan as such a customer would get
 * it: the substituted schedule ("Swapped", "Replaces …"), the slots that
 * can't be made safe and the price after swaps. Runs the same shared engine
 * as checkout, locally. Nothing is saved.
 */
function MealPlanAllergyCheckDialogContent({ open, onClose, plan, context, initialAllergies = [] }) {
  const [allergies, setAllergies] = useState(initialAllergies);
  const check = planAllergyCheck(plan, context, allergies);

  return <Dialog open={open} size="wide" onClose={onClose} title={`Allergy check: ${plan.name}`} description="Choose allergens to see the meals and price a customer with those allergies would get. This uses the same swap rules as checkout. Nothing is saved." footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
    <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <fieldset className="grid content-start gap-1">
        <legend className="text-sm font-semibold text-brand-950">Customer allergies</legend>
        {ALLERGENS.map(({ key, label }) => <div key={key} className="flex min-h-11 items-center"><CheckboxField id={`allergy-check-${key}`} label={label} checked={allergies.includes(key)} onChange={(event) => setAllergies(toggleAllergen(allergies, key, event.target.checked))} /></div>)}
      </fieldset>
      <div className="grid min-w-0 content-start gap-4" aria-live="polite">
        {check.state !== "ready" ? <p className="rounded-control border border-line bg-canvas p-3 text-sm text-muted">{check.message}</p> : <>
          <div className={`rounded-control border p-3 text-sm ${check.unresolvedCount ? "border-danger bg-red-50 text-danger" : "border-line bg-canvas text-brand-950"}`} role="status">
            {check.unresolvedCount
              ? <p className="flex items-center gap-2 font-semibold"><CircleAlert className="size-4" aria-hidden="true" />{check.unresolvedCount} {check.unresolvedCount === 1 ? "slot" : "slots"} can't be made safe. Customers with these allergies can't order this plan.</p>
              : <p className="font-semibold">{allergies.length === 0 ? "No allergies selected: the plan as scheduled." : check.substitutionCount ? `${check.substitutionCount} ${check.substitutionCount === 1 ? "meal" : "meals"} swapped. Every slot is safe.` : "No swaps needed. Every slot is safe."}</p>}
          </div>
          <section className="grid gap-3" aria-labelledby="allergy-check-price-heading">
            <h3 id="allergy-check-price-heading" className="font-semibold text-brand-950">Price after swaps</h3>
            {check.price ? <PricingBreakdown price={check.price} priceLabel="Customer price" /> : <p className="text-sm text-muted">The price can't be calculated: a meal has no price or the pricing settings could not be loaded.</p>}
          </section>
          <ol className="grid gap-3" aria-label="Schedule for these allergies">{rowsByDay(check.rows).map(([dayNumber, rows]) => <li key={dayNumber} className="rounded-control border border-line p-3">
            <h3 className="font-semibold text-brand-950">Day {dayNumber}</h3>
            <ul className="mt-2 grid gap-2">{rows.map((row) => <li key={row.key} className={`grid gap-1 rounded-control p-2 text-sm ${row.unresolvedText ? "border-2 border-danger bg-red-50" : row.swapped ? "border border-warning/40 bg-amber-50" : ""}`}>
              <p className="flex flex-wrap items-center gap-2"><strong>{row.slotLabel}</strong> · {row.meal}{row.swapped ? <span className="inline-flex items-center gap-1 rounded-full border border-warning px-2 text-xs font-semibold text-warning"><ArrowLeftRight className="size-3" aria-hidden="true" />Swapped</span> : null}</p>
              {row.replacesText ? <p className="text-xs text-brand-950">{row.replacesText}</p> : null}
              {row.unresolvedText ? <p className="text-xs font-semibold text-danger">{row.unresolvedText}</p> : null}
            </li>)}</ul>
          </li>)}</ol>
        </>}
      </div>
    </div>
  </Dialog>;
}
