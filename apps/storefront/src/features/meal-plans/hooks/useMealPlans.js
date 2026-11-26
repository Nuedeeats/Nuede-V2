import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useMenu } from "../../menu/hooks/useMenu.js";
import { getPublicMealPlans } from "../api/mealPlansApi.js";
import { hydrateMealPlans } from "../utils/mealPlanModel.js";

export const mealPlanQueryKeys = Object.freeze({
  all: ["storefront-meal-plans"],
});

/** Provides the live, periodically refreshed normalized public plan query; `enabled` defers it. */
export function useMealPlansQuery({ enabled = true } = {}) {
  return useQuery({
    enabled,
    queryKey: mealPlanQueryKeys.all,
    queryFn: getPublicMealPlans,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

/**
 * Returns published plans joined to the existing `useMenu()` products (no
 * second catalog query), plus combined loading and error state. A plan whose
 * meals are not all on the menu and orderable is marked unavailable. With
 * `enabled: false` (basket checkout) no plan request is made.
 */
export function useMealPlans({ enabled = true } = {}) {
  const plansQuery = useMealPlansQuery({ enabled });
  const menuQuery = useMenu();
  const plans = useMemo(
    () => hydrateMealPlans(plansQuery.data || [], menuQuery.data || []),
    [plansQuery.data, menuQuery.data],
  );
  return {
    plans,
    isPending: (enabled && plansQuery.isPending) || menuQuery.isPending,
    isError: (enabled && plansQuery.isError) || menuQuery.isError,
    plansQuery,
    menuQuery,
    refetch: () => Promise.all([plansQuery.refetch(), menuQuery.refetch()]),
  };
}
