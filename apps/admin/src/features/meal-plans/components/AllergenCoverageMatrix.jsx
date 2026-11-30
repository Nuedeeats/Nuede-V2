import { Panel } from "../../../components/ui/AdminPrimitives.jsx";

const cellTones = {
  clear: "border-line bg-brand-100 text-success",
  swaps: "border-line bg-canvas text-brand-950",
  unresolved: "border-danger/50 bg-red-50 text-danger",
  incomplete: "border-line bg-surface text-muted",
  unavailable: "border-line bg-surface text-muted",
};

/**
 * Renders the plans × single-allergen coverage table. Each cell shows
 * "✓ no swaps", "N swaps" or "✗ N slots can't be made safe" as text (never
 * colour alone) with a full accessible label, and opens the allergy check for
 * that plan and allergen.
 */
export function AllergenCoverageMatrix({ matrix, onOpenCell }) {
  return <Panel className="grid min-w-0 gap-4 p-5" aria-labelledby="allergen-coverage-heading">
    <div>
      <h2 id="allergen-coverage-heading" className="text-lg font-semibold text-brand-950">Allergen coverage</h2>
      <p className="mt-1 text-sm text-muted">What happens to each plan for a customer with one allergy. Select a cell to see the swapped schedule and its price.</p>
    </div>
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Allergen coverage table">
      <table className="w-full min-w-[56rem] border-collapse text-left text-sm">
        <caption className="sr-only">Allergen coverage: plans by single allergen</caption>
        <thead><tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
          <th scope="col" className="px-2 py-2">Plan</th>
          {matrix.allergens.map(({ key, label }) => <th key={key} scope="col" className="px-2 py-2">{label}</th>)}
        </tr></thead>
        <tbody>{matrix.rows.map((row) => <tr key={row.planId} className="border-b border-line last:border-0">
          <th scope="row" className="px-2 py-2 font-semibold text-brand-950">{row.planName}</th>
          {row.cells.map((cell) => <td key={cell.allergen} className="px-1 py-1.5 align-top">
            {cell.status === "incomplete" || cell.status === "unavailable"
              ? <span className={`block rounded-control border px-2 py-1.5 text-xs ${cellTones[cell.status]}`} aria-label={cell.label}>{cell.text}</span>
              : <button type="button" className={`block w-full rounded-control border px-2 py-1.5 text-left text-xs font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 ${cellTones[cell.status]}`} aria-label={`${cell.label}. Open the allergy check.`} onClick={() => onOpenCell(row.planId, cell.allergen)}>{cell.text}</button>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="text-sm text-muted">Slots that can't be made safe usually mean no meal tagged for that slot is free of that allergen. Fix it by tagging more meals for the slot on the Menu page (“Can be swapped into”) or adding a suitable meal.</p>
  </Panel>;
}
