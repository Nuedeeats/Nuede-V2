import { ALLERGENS, DIETITIAN_PHONE, GOALS } from "@nuede/validation/meal-plans";
import { useState } from "react";

import { Panel, StatusBadge } from "../../../components/ui/AdminPrimitives.jsx";
import { CheckboxField, SelectInput } from "../../../components/ui/FormControls.jsx";
import { allergenLabel, toggleAllergen } from "../../catalog/utils/catalogUtils.js";
import { previewRecommendation } from "../utils/mealPlanAdminModel.js";

/**
 * Lets the admin try quiz answers (goal and allergies) and shows which plan
 * the shared `recommendMealPlan` rule would recommend, and why each other plan
 * was ranked lower or left out. Hidden plans can be included so the setup can
 * be checked before anything is published.
 */
export function RecommendationPreview({ plans, catalog }) {
  const [goal, setGoal] = useState("");
  const [allergies, setAllergies] = useState([]);
  const [includeHidden, setIncludeHidden] = useState(true);
  const result = previewRecommendation(plans, catalog, { goal: goal || null, allergies, includeHidden });

  return <Panel className="grid gap-5 p-5" aria-labelledby="recommendation-preview-heading">
    <div>
      <h2 id="recommendation-preview-heading" className="text-lg font-semibold text-brand-950">Recommendation preview</h2>
      <p className="mt-1 text-sm text-muted">Answer the customer quiz here to check what it would recommend. Nothing is saved.</p>
    </div>
    <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="grid content-start gap-4">
        <SelectInput label="Customer goal" value={goal} onChange={(event) => setGoal(event.target.value)}>
          <option value="">No goal chosen</option>
          {GOALS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </SelectInput>
        <fieldset className="grid gap-1">
          <legend className="text-sm font-semibold text-brand-950">Customer allergies</legend>
          {ALLERGENS.map(({ key, label }) => <div key={key} className="flex min-h-11 items-center"><CheckboxField id={`preview-allergen-${key}`} label={label} checked={allergies.includes(key)} onChange={(event) => setAllergies(toggleAllergen(allergies, key, event.target.checked))} /></div>)}
        </fieldset>
        <CheckboxField id="preview-include-hidden" label="Include hidden plans" help="Treat hidden plans as if published, so you can check them before launch." checked={includeHidden} onChange={(event) => setIncludeHidden(event.target.checked)} />
      </div>
      <div className="grid content-start gap-4">
        <div className="rounded-control border border-line bg-canvas p-4" role="status" aria-live="polite">
          {result.recommended ? <>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-brand-700">Recommended</p>
            <p className="mt-1 text-xl font-semibold text-brand-950">{result.recommended.plan.name}</p>
            <p className="mt-1 text-sm text-muted">{result.reason}</p>
          </> : result.allPlansConflict ? <>
            <p className="font-semibold text-danger">No recommendation: every ready plan contains a declared allergen.</p>
            <p className="mt-1 text-sm text-muted">Customers with these answers are asked to contact the dietitian on {DIETITIAN_PHONE} before ordering.</p>
          </> : <>
            <p className="font-semibold text-brand-950">No plan can be recommended yet.</p>
            <p className="mt-1 text-sm text-muted">A plan is only recommended once it is ready to publish (and is not sold out). See each plan's reasons below.</p>
          </>}
        </div>
        <ol className="grid gap-2" aria-label="Plans in ranking order">
          {result.ranked.map((entry, index) => <li key={entry.plan.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line p-3 text-sm">
            <div>
              <p className="font-semibold text-brand-950">{index + 1}. {entry.plan.name}</p>
              <p className="mt-1 text-xs text-muted">{entry.matchesGoal ? "Matches the goal" : "Does not match the goal"}{entry.conflicts.length ? ` · Contains ${entry.conflicts.map(allergenLabel).join(", ")}` : allergies.length ? " · None of the declared allergens" : ""}</p>
            </div>
            {entry.excludedReason ? <StatusBadge tone={entry.conflicts.length ? "danger" : "neutral"}>{entry.excludedReason}</StatusBadge> : <StatusBadge tone="success">{result.recommended?.plan.id === entry.plan.id ? "Recommended" : "Eligible"}</StatusBadge>}
          </li>)}
        </ol>
      </div>
    </div>
  </Panel>;
}
