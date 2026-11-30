import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { getMealPlanQuotes } from "../api/mealPlanQuoteApi.js";
import { allergiesKey, QUOTE_STATUS } from "../utils/mealPlanQuoteModel.js";

export const MEAL_PLAN_QUOTE_DEBOUNCE_MS = 300;

export const mealPlanQuoteKeys = Object.freeze({
  all: ["storefront-meal-plan-quotes"],
  /** Plan IDs and allergies, both sorted, so equal requests share a cache entry. */
  list: (planIds, allergyKey) => ["storefront-meal-plan-quotes", [...planIds].sort().join(","), allergyKey],
});

const emptyQuotes = new Map();
const loadingEntry = Object.freeze({ status: QUOTE_STATUS.loading });

/** Returns `value` once it has stopped changing for `delayMs`. */
function useDebouncedValue(value, delayMs) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Loads server quotes (`quote-meal-plan`) for plans and the customer's
 * selected allergies with TanStack Query: the key is the plan IDs plus the
 * allergies, both sorted; allergy changes are debounced by about 300 ms; the
 * previous data stays visible while a new quote loads; failures retry once;
 * quotes refresh when the window regains focus.
 *
 * Returns:
 * - `entry(planId)`: `{ status: "loading" }`, `{ status: "ok", quote }` or
 *   `{ status: "error", code }`;
 * - `isCurrent`: the data shown was quoted for exactly these allergies (false
 *   while debouncing or showing the previous allergies' data);
 * - query state (`isPending`, `isError`, `isFetching`, `refetch`, `query`).
 */
export function useMealPlanQuotes(planIds = [], allergies = [], { enabled = true } = {}) {
  const ids = useMemo(() => [...new Set(planIds)].sort(), [planIds]);
  const requestedKey = allergiesKey(allergies);
  const debouncedKey = useDebouncedValue(requestedKey, MEAL_PLAN_QUOTE_DEBOUNCE_MS);
  const query = useQuery({
    enabled: enabled && ids.length > 0,
    queryKey: mealPlanQuoteKeys.list(ids, debouncedKey),
    queryFn: async () => ({
      allergiesKey: debouncedKey,
      quotes: await getMealPlanQuotes({ mealPlanIds: ids, allergies: debouncedKey ? debouncedKey.split(",") : [] }),
    }),
    placeholderData: keepPreviousData,
    retry: 1,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
  const quotes = query.data?.quotes ?? emptyQuotes;
  const isCurrent = Boolean(query.data) && !query.isPlaceholderData && query.data.allergiesKey === requestedKey;
  return {
    quotes,
    isCurrent,
    dataAllergiesKey: query.data?.allergiesKey ?? null,
    entry: (planId) => (query.isError && !query.data ? Object.freeze({ status: QUOTE_STATUS.error, code: query.error?.code || "MEAL_PLAN_QUOTE_FAILED" }) : quotes.get(planId) ?? loadingEntry),
    isPending: query.isPending,
    isError: query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch,
    query,
  };
}
