import { BEST_SELLER_LIMIT, selectBestSellers } from "@nuede/domain/best-sellers";

/**
 * Whether customers can see a meal on the storefront menu. Mirrors the public
 * products policy (not hidden or archived) and the storefront's enabled-category
 * join, so the admin preview matches the home page exactly.
 */
export function isCustomerVisible(product) {
  return Boolean(product) && !["hidden", "archived"].includes(product.status) && product.category?.is_enabled !== false;
}

/** Sorts admin rows the way the storefront menu does: sort order, then name. */
function menuOrder(left, right) {
  return (left.sort_order ?? 0) - (right.sort_order ?? 0) || String(left.name).localeCompare(String(right.name));
}

/**
 * Previews the home page best-seller section from admin catalog rows.
 * Returns the shared selection (mode and meals shown) plus every picked meal,
 * including picks customers cannot currently see.
 */
export function previewBestSellers(products, ranking = []) {
  const rows = Array.isArray(products) ? [...products].sort(menuOrder) : [];
  const visible = rows.filter(isCustomerVisible).map((product) => ({ ...product, isFeatured: product.is_featured === true }));
  const selection = selectBestSellers({ products: visible, ranking });
  const picks = rows.filter((product) => product.is_featured === true);
  return {
    ...selection,
    picks,
    hiddenPicks: picks.filter((product) => !isCustomerVisible(product)),
    canPickMore: picks.length < BEST_SELLER_LIMIT,
  };
}
