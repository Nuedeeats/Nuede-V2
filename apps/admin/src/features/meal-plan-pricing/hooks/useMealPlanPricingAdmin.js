import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getMealPlanPricingSettings, updateMealPlanPricingSettings } from "../api/mealPlanPricingApi.js";

export const mealPlanPricingQueryKeys = Object.freeze({
  settings: ["admin-meal-plan-pricing", "settings"],
});

/** Provides the admin-only meal-plan pricing settings. Permission errors are not retried. */
export function useMealPlanPricingSettings() {
  return useQuery({ queryKey: mealPlanPricingQueryKeys.settings, queryFn: getMealPlanPricingSettings, retry: false });
}

/**
 * Saves the pricing rules. The cache is replaced only with the row the server
 * returns after a successful update (never optimistically), then refetched.
 */
export function useUpdateMealPlanPricingSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateMealPlanPricingSettings,
    onSuccess: async (saved) => {
      queryClient.setQueryData(mealPlanPricingQueryKeys.settings, saved);
      await queryClient.invalidateQueries({ queryKey: mealPlanPricingQueryKeys.settings });
    },
  });
}
