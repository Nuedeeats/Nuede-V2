import { StatusBadge } from "../../../components/ui/AdminPrimitives.jsx";
import { allergenLabel, canonicalAllergenKeys } from "../utils/catalogUtils.js";

/**
 * Renders compact allergen chips in the shared display order. With no
 * allergens it renders `emptyLabel` (nothing when that is empty), so callers
 * decide whether "none" is a confirmed fact or simply unknown.
 */
export function AllergenChips({ allergens = [], label = "Contains", emptyLabel = "" }) {
  const keys = canonicalAllergenKeys(allergens);
  if (!keys.length) return emptyLabel ? <p className="text-xs text-muted">{emptyLabel}</p> : null;
  return <ul className="flex flex-wrap gap-1" aria-label={label}>
    {keys.map((key) => <li key={key} className="inline-flex min-h-6 items-center rounded-full border border-line bg-canvas px-2 text-[0.7rem] font-semibold text-brand-950">{allergenLabel(key)}</li>)}
  </ul>;
}

/** Renders the warning badge shown while allergen information is unreviewed. */
export function UnconfirmedAllergensBadge() {
  return <StatusBadge tone="warning">Allergens not confirmed</StatusBadge>;
}
