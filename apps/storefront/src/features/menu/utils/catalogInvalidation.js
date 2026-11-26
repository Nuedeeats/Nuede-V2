/**
 * Coalesces realtime catalog events into bounded React Query invalidations.
 * A fixed window, rather than a trailing debounce, prevents continuous edits
 * from postponing customer-visible availability updates indefinitely.
 */
export function createCatalogInvalidator(queryClient, queryKeys, windowMs = 100) {
  let timer = null;
  let categoriesPending = false;
  let mealPlansPending = false;
  let disposed = false;
  /**
   * Schedules a product refresh and optionally the category or meal-plan
   * queries. Plans are joined to products in the browser, so a product change
   * alone refreshes plan availability without refetching the plans.
   */
  function schedule({ categories = false, mealPlans = false } = {}) {
    if (disposed) return;
    categoriesPending ||= categories;
    mealPlansPending ||= mealPlans;
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const refreshCategories = categoriesPending;
      const refreshMealPlans = mealPlansPending;
      categoriesPending = false;
      mealPlansPending = false;
      if (refreshCategories) void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      if (refreshMealPlans && queryKeys.mealPlans) void queryClient.invalidateQueries({ queryKey: queryKeys.mealPlans });
      void queryClient.invalidateQueries({ queryKey: queryKeys.products });
    }, windowMs);
  }
  return {
    products: () => schedule(),
    categories: () => schedule({ categories: true }),
    mealPlans: () => schedule({ mealPlans: true }),
    cancel: () => { disposed = true; clearTimeout(timer); timer = null; categoriesPending = false; mealPlansPending = false; },
  };
}
