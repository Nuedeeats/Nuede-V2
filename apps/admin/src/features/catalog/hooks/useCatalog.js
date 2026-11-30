import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  clearBestSellerPicks,
  createAddon,
  createCategory,
  createStandardProduct,
  deleteAddon,
  deleteProduct,
  deleteVariant,
  getBestSellerRanking,
  listAddons,
  listCategories,
  listMealCosts,
  listProducts,
  reorderVariants,
  saveGroupedProduct,
  saveMealCost,
  saveVariant,
  setCategoryEnabled,
  setProductBestSeller,
  updateAddon,
  updateCategory,
  updateProductStatus,
  updateStandardProduct,
} from "../api/catalogApi.js";

export const catalogQueryKeys = Object.freeze({
  all: ["admin-catalog"],
  categories: ["admin-catalog", "categories"],
  products: ["admin-catalog", "products"],
  addons: ["admin-catalog", "addons"],
  // Admin-only cost prices (Meal Plan v2). Kept apart from products so no
  // shared product cache ever holds cost data.
  mealCosts: ["admin-catalog", "meal-costs"],
  // Nested under products: the ranking hides meals customers cannot see, so
  // every product change (which invalidates the products prefix) refreshes it.
  bestSellerRanking: ["admin-catalog", "products", "best-seller-ranking"],
});

/** Provides the ordered category query used by catalog editors. */
export function useCategories() {
  return useQuery({ queryKey: catalogQueryKeys.categories, queryFn: listCategories });
}

/** Provides the complete normalized admin product query. */
export function useProducts() {
  return useQuery({ queryKey: catalogQueryKeys.products, queryFn: listProducts });
}

/** Provides standard products eligible for add-on management. */
export function useStandardProducts() {
  return useProducts();
}

/** Provides the complete product add-on query. */
export function useAddons() {
  return useQuery({ queryKey: catalogQueryKeys.addons, queryFn: listAddons });
}

/** Creates a catalog mutation that invalidates its affected query keys on success. */
function useCatalogMutation(mutationFn, keys = [catalogQueryKeys.products]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async () => Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
}

/** Creates the category-creation mutation and refreshes category data. */
export function useCreateCategory() {
  return useCatalogMutation(createCategory, [catalogQueryKeys.categories, catalogQueryKeys.products]);
}
/** Creates the category-update mutation and refreshes category data. */
export function useUpdateCategory() {
  return useCatalogMutation(updateCategory, [catalogQueryKeys.categories, catalogQueryKeys.products]);
}
/** Creates the category availability mutation and refreshes dependent catalog data. */
export function useSetCategoryEnabled() {
  return useCatalogMutation(setCategoryEnabled, [catalogQueryKeys.categories, catalogQueryKeys.products]);
}
/** Creates the standard-product creation mutation. */
export function useCreateProduct() { return useCatalogMutation(createStandardProduct); }
/** Creates the standard-product update mutation. */
export function useUpdateProduct() { return useCatalogMutation(updateStandardProduct); }
/** Creates the grouped-product upsert mutation. */
export function useSaveGroupedProduct() { return useCatalogMutation(saveGroupedProduct); }
/** Creates the product availability mutation. */
export function useUpdateProductStatus() { return useCatalogMutation(updateProductStatus); }
/** Provides the automatic best-seller ranking (recent sales) for the Menu page preview. */
export function useBestSellerRanking() {
  return useQuery({ queryKey: catalogQueryKeys.bestSellerRanking, queryFn: getBestSellerRanking, retry: false });
}
/** Creates the mutation that picks or unpicks one meal as a best seller. */
export function useSetProductBestSeller() { return useCatalogMutation(setProductBestSeller); }
/** Creates the mutation that clears every pick (back to automatic best sellers). */
export function useClearBestSellerPicks() { return useCatalogMutation(clearBestSellerPicks); }
/** Creates the audited product-deletion mutation. */
export function useDeleteProduct() { return useCatalogMutation(deleteProduct, [catalogQueryKeys.products, catalogQueryKeys.mealCosts]); }
/** Creates the grouped-variant upsert mutation. */
export function useSaveVariant() { return useCatalogMutation(saveVariant); }
/** Creates the grouped-variant deletion mutation. */
export function useDeleteVariant() { return useCatalogMutation(deleteVariant, [catalogQueryKeys.products, catalogQueryKeys.mealCosts]); }
/** Creates the exact-set variant reorder mutation. */
export function useReorderVariants() { return useCatalogMutation(reorderVariants); }
/** Creates the add-on mutation and refreshes add-ons plus assigned products. */
export function useCreateAddon() {
  return useCatalogMutation(createAddon, [catalogQueryKeys.addons, catalogQueryKeys.products]);
}
/** Updates an add-on and refreshes add-ons plus assigned products. */
export function useUpdateAddon() {
  return useCatalogMutation(updateAddon, [catalogQueryKeys.addons, catalogQueryKeys.products]);
}
/** Deletes an add-on and refreshes add-ons plus assigned products. */
export function useDeleteAddon() {
  return useCatalogMutation(deleteAddon, [catalogQueryKeys.addons, catalogQueryKeys.products]);
}

/**
 * Provides the admin-only cost prices. A permission failure is not retried and
 * is surfaced as `error` so the UI can say costs are unavailable.
 */
export function useMealCosts() {
  return useQuery({ queryKey: catalogQueryKeys.mealCosts, queryFn: listMealCosts, retry: false });
}

/** Sets, changes or clears one meal or option cost price. */
export function useSaveMealCost() {
  return useCatalogMutation(saveMealCost, [catalogQueryKeys.mealCosts]);
}
