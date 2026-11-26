import { allergenLabelList } from "../utils/mealPlanModel.js";

/**
 * Renders a plan's derived allergens as a labelled list of chips. Allergens
 * the customer declared (`highlight`) are marked in danger colour with text,
 * never colour alone. With no allergens it states what is known: none of the
 * nine listed allergens, or that the information is still being reviewed.
 */
export function AllergenChips({ allergens = [], highlight = [], unconfirmed = false, label = "Contains" }) {
  const declared = new Set(highlight);
  if (!allergens.length) {
    return <p className="text-sm text-muted">{unconfirmed ? "Allergen information is being reviewed." : "Contains none of the nine listed allergens."}</p>;
  }
  return (
    <div className="text-sm">
      <p className="font-semibold text-brand-950">{label}:</p>
      <ul className="mt-2 flex flex-wrap gap-2" aria-label={`${label} allergens`}>
        {allergens.map((key) => {
          const [text] = allergenLabelList([key]);
          const isDeclared = declared.has(key);
          return (
            <li key={key} className={`inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold ${isDeclared ? "bg-red-50 text-danger ring-1 ring-red-200" : "bg-line/60 text-brand-950"}`}>
              {text}{isDeclared ? <span> · your allergy</span> : null}
            </li>
          );
        })}
      </ul>
      {unconfirmed ? <p className="mt-2 text-xs text-muted">Some allergen information is still being reviewed.</p> : null}
    </div>
  );
}
