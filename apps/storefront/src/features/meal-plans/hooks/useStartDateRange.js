import { mealPlanStartDateRange } from "@nuede/domain/meal-plans";
import { useSyncExternalStore } from "react";

let cachedRange = null;

/** Returns today's Lagos start window, reusing the same object until the date changes. */
function currentRange() {
  const range = mealPlanStartDateRange(new Date());
  if (!cachedRange || cachedRange.today !== range.today) cachedRange = range;
  return cachedRange;
}

/** Re-checks the window every minute so an open page rolls over at Lagos midnight. */
function subscribe(onChange) {
  const timer = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(timer);
}

/**
 * Returns `{ today, min, max }`, the allowed Africa/Lagos start-date window
 * (tomorrow up to 30 days ahead), or null while prerendering and hydrating so
 * build-time dates never reach the customer's page.
 */
export function useStartDateRange() {
  return useSyncExternalStore(subscribe, currentRange, () => null);
}
