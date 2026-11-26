import { mealPlanSelectionStorageSchema } from "@nuede/validation/meal-plans";

// The customer's chosen plan, start date and quiz answers. Kept only in this
// browser until an order is placed (assumption A10); never trusted by the
// server, which reloads the plan and recomputes allergy conflicts.

export const MEAL_PLAN_SELECTION_STORAGE_KEY = "nuede:v2:meal-plan-selection";
export const MEAL_PLAN_SELECTION_VERSION = 1;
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

/** Returns a frozen copy of a valid selection, or the empty selection for anything else. */
export function normalizeMealPlanSelection(value) {
  const parsed = mealPlanSelectionStorageSchema.safeParse(value);
  if (!parsed.success) return EMPTY_MEAL_PLAN_SELECTION;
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
 */
export function applyMealPlanSelectionChange(current, patch = {}) {
  const next = { ...current, ...patch, version: MEAL_PLAN_SELECTION_VERSION };
  if (typeof next.otherAllergies === "string") next.otherAllergies = next.otherAllergies.trim();
  const answersChanged = next.mealPlanId !== current.mealPlanId
    || !sameKeys(next.allergies, current.allergies)
    || next.otherAllergies !== current.otherAllergies;
  if (answersChanged && patch.allergyAcknowledged === undefined) next.allergyAcknowledged = false;
  // An invalid patch must not wipe good answers; keep the current selection.
  return mealPlanSelectionStorageSchema.safeParse(next).success ? normalizeMealPlanSelection(next) : current;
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
