import { useQuery } from "@tanstack/react-query";

import { getBestSellerRanking, getCategories, getMenuProducts, getProductSlugRedirects } from "../api/menuApi.js";

export const menuQueryKeys = Object.freeze({
  all: ["storefront-menu"],
  categories: ["storefront-menu", "categories"],
  products: ["storefront-menu", "products"],
  redirects: ["storefront-menu", "slug-redirects"],
  bestSellers: ["storefront-menu", "best-sellers"],
});

const menuQueryOptions = {
  refetchInterval: 60_000,
  refetchIntervalInBackground: false,
};

/** Provides the live, periodically refreshed public category query. */
export function useCategories() {
  return useQuery({ ...menuQueryOptions, queryKey: menuQueryKeys.categories, queryFn: getCategories });
}

/** Provides the live, periodically refreshed normalized product query. */
export function useMenu() {
  return useQuery({ ...menuQueryOptions, queryKey: menuQueryKeys.products, queryFn: getMenuProducts });
}

export function useProductSlugRedirects() {
  return useQuery({ ...menuQueryOptions, queryKey: menuQueryKeys.redirects, queryFn: getProductSlugRedirects });
}

/**
 * Provides the recent-sales best-seller ranking. The home page treats a
 * failure as "no ranking", so customers never see an error for it.
 */
export function useBestSellerRanking() {
  return useQuery({ ...menuQueryOptions, queryKey: menuQueryKeys.bestSellers, queryFn: getBestSellerRanking });
}
