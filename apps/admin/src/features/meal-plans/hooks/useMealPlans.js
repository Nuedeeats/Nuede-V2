import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { listMealPlans, saveMealPlanSchedule, updateMealPlanDetails, updateMealPlanStatus } from "../api/mealPlansApi.js";

export const mealPlanQueryKeys = Object.freeze({
  all: ["admin-meal-plans"],
  list: ["admin-meal-plans", "list"],
});

/** Provides every meal plan with its schedule and scheduled meals. */
export function useMealPlans() {
  return useQuery({ queryKey: mealPlanQueryKeys.list, queryFn: listMealPlans });
}

/** Creates a meal-plan mutation that refreshes the plan list after success. */
function useMealPlanMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: mealPlanQueryKeys.all }),
  });
}

/** Creates the plan details and image mutation. */
export function useUpdateMealPlanDetails() { return useMealPlanMutation(updateMealPlanDetails); }
/** Creates the publish / sold out / hide mutation. */
export function useUpdateMealPlanStatus() { return useMealPlanMutation(updateMealPlanStatus); }
/** Creates the atomic schedule save mutation. */
export function useSaveMealPlanSchedule() { return useMealPlanMutation(saveMealPlanSchedule); }
