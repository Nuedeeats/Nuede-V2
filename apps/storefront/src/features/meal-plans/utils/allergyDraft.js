import { ALLERGEN_KEYS } from "@nuede/validation/meal-plans";

// Form state for the allergy question, shared by the quiz, the plan page and
// checkout. `none` and `otherSelected` exist only in the form; the saved
// selection keeps just `allergies` and the trimmed `otherAllergies` text.

/** Returns allergen keys in the shared display order without duplicates. */
export function orderAllergens(keys = []) {
  const present = new Set(keys);
  return ALLERGEN_KEYS.filter((key) => present.has(key));
}

/**
 * Builds form state from saved answers. "No allergies" starts ticked only when
 * the customer has answered before (`answered`) and declared nothing.
 */
export function allergyDraftFromAnswers({ allergies = [], otherAllergies = "" } = {}, answered = false) {
  const other = String(otherAllergies ?? "");
  return {
    allergies: orderAllergens(allergies),
    otherSelected: other.trim() !== "",
    otherAllergies: other,
    none: answered && allergies.length === 0 && other.trim() === "",
  };
}

/** Returns the answers to save from form state; unticked "Other" sends no text. */
export function answersFromAllergyDraft(draft) {
  return {
    allergies: orderAllergens(draft.allergies),
    otherAllergies: draft.otherSelected ? String(draft.otherAllergies ?? "").trim() : "",
  };
}

/** Toggles one allergen; choosing any allergen clears "No allergies". */
export function toggleDraftAllergen(draft, key, checked) {
  const allergies = checked ? orderAllergens([...draft.allergies, key]) : draft.allergies.filter((value) => value !== key);
  return { ...draft, allergies, none: checked ? false : draft.none };
}

/** Sets "No allergies"; ticking it clears every allergen and the "Other" text. */
export function setDraftNone(draft, checked) {
  return checked ? { allergies: [], otherSelected: false, otherAllergies: "", none: true } : { ...draft, none: false };
}

/** Sets the "Other allergies" option; unticking it clears its text. */
export function setDraftOther(draft, checked) {
  return { ...draft, otherSelected: checked, otherAllergies: checked ? draft.otherAllergies : "", none: checked ? false : draft.none };
}
