import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyMealPlanSelectionChange,
  clearStoredMealPlanSelection,
  EMPTY_MEAL_PLAN_SELECTION,
  getStoredMealPlanSelection,
  MEAL_PLAN_SELECTION_STORAGE_KEY,
  parseMealPlanSelection,
  removeLegacyPlannerState,
  setStoredMealPlanSelection,
} from "../storage/mealPlanSelectionStorage.js";

/**
 * Owns the saved meal-plan selection for one page: it loads it from browser
 * storage, writes every change, follows other tabs through the `storage`
 * event (as the cart does), and deletes the retired planner's key once.
 * `ready` is false until the stored value has been read, so prerendered HTML
 * and hydration both start from the empty selection.
 */
export function useMealPlanSelection() {
  const deferredHydration = Boolean(globalThis.__NUEDE_PRERENDER_HYDRATION__);
  const isBrowser = typeof window !== "undefined";
  const [state, setState] = useState(() => ({
    selection: deferredHydration || !isBrowser ? EMPTY_MEAL_PLAN_SELECTION : getStoredMealPlanSelection(),
    ready: !deferredHydration && isBrowser,
  }));
  const selectionRef = useRef(state.selection);

  const replace = useCallback((selection) => {
    selectionRef.current = selection;
    setState({ selection, ready: true });
  }, []);

  useEffect(() => {
    removeLegacyPlannerState();
    if (deferredHydration) queueMicrotask(() => replace(getStoredMealPlanSelection()));
    /** Replaces local state when another tab changes the stored selection. */
    function handleStorage(event) {
      if (event.key !== MEAL_PLAN_SELECTION_STORAGE_KEY) return;
      replace(parseMealPlanSelection(event.newValue));
    }
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [deferredHydration, replace]);

  const update = useCallback((patch) => {
    const next = applyMealPlanSelectionChange(selectionRef.current, patch);
    replace(next);
    return { selection: next, persisted: setStoredMealPlanSelection(next) };
  }, [replace]);

  const clear = useCallback(() => {
    replace(EMPTY_MEAL_PLAN_SELECTION);
    return clearStoredMealPlanSelection();
  }, [replace]);

  return { selection: state.selection, ready: state.ready, update, clear };
}
