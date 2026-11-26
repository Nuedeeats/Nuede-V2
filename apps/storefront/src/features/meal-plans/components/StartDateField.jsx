import { TextInput } from "../../../components/ui/FormControls.jsx";
import { formatPlanDate } from "../utils/mealPlanModel.js";

/**
 * Renders the native start-date picker limited to the Lagos window (`range`
 * from `useStartDateRange`). While `range` is null (prerender and hydration)
 * it renders a placeholder so no build-time date is shown.
 */
export function StartDateField({ id, value, onChange, range, error = "" }) {
  if (!range) return <p className="text-sm text-muted">Loading available start dates…</p>;
  return (
    <TextInput
      id={id}
      type="date"
      label="Start date"
      required
      min={range.min}
      max={range.max}
      value={value || ""}
      error={error}
      help={`Choose a day from ${formatPlanDate(range.min)} to ${formatPlanDate(range.max)} (Lagos time).`}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
