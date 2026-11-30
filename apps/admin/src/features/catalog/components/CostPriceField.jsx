import { TextInput } from "../../../components/ui/FormControls.jsx";
import { marginHintFromInputs } from "../utils/mealCostUtils.js";

/**
 * Optional admin-only "Cost price (NGN)" input with a live margin hint under
 * the price and cost. The hint uses A4 (margin = (price − cost) ÷ price) and
 * turns to the warning colour when the cost is at or above the price.
 *
 * `access` comes from `costFieldAccess`: "edit", "read" (editor role),
 * "loading" or "unavailable" (cost prices could not be loaded). Only "edit"
 * enables the input.
 */
export function CostPriceField({ priceNgn, costNgn, access, error, inputProps, idPrefix }) {
  const hint = ["loading", "unavailable"].includes(access) ? null : marginHintFromInputs({ priceNgn, costNgn });
  const help = access === "loading"
    ? "Loading cost prices…"
    : access === "unavailable"
    ? "Cost prices could not be loaded, so this field is locked. Other changes still save."
    : access === "read"
      ? "Only owners and administrators can change cost prices."
      : "Admin-only. Never shown to customers. Leave blank if you don't know it yet.";
  const hintId = `${idPrefix}-margin-hint`;

  return <div className="grid gap-2">
    <TextInput id={`${idPrefix}-cost`} label="Cost price (NGN)" inputMode="decimal" placeholder="4200" help={help} error={error} disabled={access !== "edit"} {...inputProps} />
    {hint ? <p id={hintId} role="status" aria-live="polite" className={`rounded-control px-3 py-2 text-sm ${hint.tone === "warning" ? "bg-amber-50 font-semibold text-warning" : "bg-canvas text-muted"}`}>{hint.message}</p> : null}
  </div>;
}

