import { mealPlanSelectionStorageV2Schema } from "@nuede/validation/meal-plan-quote";
import { mealPlanSelectionStorageSchema as legacySelectionSchema } from "@nuede/validation/meal-plans";

// The customer's chosen plan, start date and quiz answers. Kept only in this
// browser until an order is placed (assumption A10); never trusted by the
// server, which reloads the plan and recomputes allergy conflicts.
//
// Meal Plan v2 (Cycle 10): version 2 adds `quoteSignature`, the signature of
// the server quote the customer last confirmed for this plan and these
// allergies. Version 1 selections are migrated with a null signature, and the
// plan page or checkout re-quotes before anything can be ordered.

export const MEAL_PLAN_SELECTION_STORAGE_KEY = "nuede:v2:meal-plan-selection";
export const MEAL_PLAN_SELECTION_VERSION = 2;
// Written by the retired customer-built planner; removed on first load.
export const LEGACY_PLANNER_STORAGE_KEY = "nuede:v2:meal-plan";

export const EMPTY_MEAL_PLAN_SELECTION = Object.freeze({
  version: MEAL_PLAN_SELECTION_VERSION,
  mealPlanId: null,
  startDate: null,
  goal: null,
  allergies: Object.freeze([]),
  otherAllergies: "",
  allergyAcknowledged: false,
  quoteSignature: null,
});

/** Resolves an injected storage adapter or the browser's accessible localStorage. */
function browserStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

/**
 * Returns a frozen copy of a valid version 2 selection, or migrates a valid
 * version 1 selection (adding a null `quoteSignature`, so it is re-quoted),
 * or returns the empty selection for anything else. Never throws.
 */
export function normalizeMealPlanSelection(value) {
  let parsed = mealPlanSelectionStorageV2Schema.safeParse(value);
  if (!parsed.success) {
    const legacy = legacySelectionSchema.safeParse(value);
    if (!legacy.success) return EMPTY_MEAL_PLAN_SELECTION;
    parsed = mealPlanSelectionStorageV2Schema.safeParse({ ...legacy.data, version: MEAL_PLAN_SELECTION_VERSION, quoteSignature: null });
    if (!parsed.success) return EMPTY_MEAL_PLAN_SELECTION;
  }
  return Object.freeze({ ...parsed.data, allergies: Object.freeze([...parsed.data.allergies]) });
}

/** Returns whether two allergen lists contain the same keys. */
function sameKeys(left = [], right = []) {
  return left.length === right.length && [...left].sort().join() === [...right].sort().join();
}

/**
 * Applies a partial change to a selection and returns the validated result.
 * The allergy acknowledgement is reset whenever the plan or the allergy
 * answers change, unless the same change explicitly records a fresh
 * acknowledgement (the customer ticked the box for this plan and these answers).
 * The confirmed quote signature is likewise cleared when the plan or the
 * selected allergens change (they change the quote), unless the same change
 * records the signature of the quote shown for the new answers.
 */
export function applyMealPlanSelectionChange(current, patch = {}) {
  const next = { ...current, ...patch, version: MEAL_PLAN_SELECTION_VERSION };
  if (typeof next.otherAllergies === "string") next.otherAllergies = next.otherAllergies.trim();
  const answersChanged = next.mealPlanId !== current.mealPlanId
    || !sameKeys(next.allergies, current.allergies)
    || next.otherAllergies !== current.otherAllergies;
  if (answersChanged && patch.allergyAcknowledged === undefined) next.allergyAcknowledged = false;
  const quoteChanged = next.mealPlanId !== current.mealPlanId || !sameKeys(next.allergies, current.allergies);
  if (quoteChanged && patch.quoteSignature === undefined) next.quoteSignature = null;
  if (next.quoteSignature === undefined) next.quoteSignature = null;
  // An invalid patch must not wipe good answers; keep the current selection.
  return mealPlanSelectionStorageV2Schema.safeParse(next).success ? normalizeMealPlanSelection(next) : current;
}

/** Parses serialized selection text, falling back to the empty selection. */
export function parseMealPlanSelection(serialized) {
  if (serialized === null || serialized === undefined || serialized === "") return EMPTY_MEAL_PLAN_SELECTION;
  try {
    return normalizeMealPlanSelection(JSON.parse(serialized));
  } catch {
    return EMPTY_MEAL_PLAN_SELECTION;
  }
}

/** Reads the stored selection without exposing storage exceptions. */
export function getStoredMealPlanSelection(storage) {
  const target = browserStorage(storage);
  if (!target) return EMPTY_MEAL_PLAN_SELECTION;
  try {
    return parseMealPlanSelection(target.getItem(MEAL_PLAN_SELECTION_STORAGE_KEY));
  } catch {
    return EMPTY_MEAL_PLAN_SELECTION;
  }
}

/** Persists a validated selection and reports whether the write succeeded. */
export function setStoredMealPlanSelection(selection, storage) {
  const target = browserStorage(storage);
  if (!target) return false;
  try {
    target.setItem(MEAL_PLAN_SELECTION_STORAGE_KEY, JSON.stringify(normalizeMealPlanSelection(selection)));
    return true;
  } catch {
    return false;
  }
}

/** Removes the stored selection, including the goal and allergy answers. */
export function clearStoredMealPlanSelection(storage) {
  const target = browserStorage(storage);
  if (!target) return false;
  try {
    target.removeItem(MEAL_PLAN_SELECTION_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Deletes the retired planner's saved plan; returns whether storage was reachable. */
export function removeLegacyPlannerState(storage) {
  const target = browserStorage(storage);
  if (!target) return false;
  try {
    target.removeItem(LEGACY_PLANNER_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
