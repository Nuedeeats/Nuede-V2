// Best sellers on the storefront home page. Shared by the storefront (what
// customers see) and the admin Menu page (which previews it), so both always
// agree on the mode and the meals.

/** Most meals shown in the best-seller section, and most meals an admin may pick. */
export const BEST_SELLER_LIMIT = 8;

/** Days of sales counted by the automatic ranking (see get_storefront_best_sellers). */
export const BEST_SELLER_WINDOW_DAYS = 30;

/**
 * The section's mode:
 * - manual: at least one picked meal is visible to customers; only picks show.
 * - automatic: no visible picks; the recent sales ranking decides.
 * - none: no visible picks and no recent sales; the section is not called
 *   "best sellers" and shows the first meals on the menu instead.
 */
export const BEST_SELLER_MODES = Object.freeze({ manual: "manual", automatic: "automatic", none: "none" });

/** Converts the database ranking rows into `{ productId, rank }`, best first. */
export function normalizeBestSellerRanking(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => ({ productId: row?.product_id ?? row?.productId ?? null, rank: Number(row?.sales_rank ?? row?.rank) }))
    .filter((row) => typeof row.productId === "string" && row.productId && Number.isFinite(row.rank))
    .sort((left, right) => left.rank - right.rank);
}

/**
 * Chooses the best-seller meals.
 *
 * @param {object} options
 * @param {Array<{id: string, isFeatured?: boolean}>} options.products Meals customers can see, in menu order.
 * @param {Array<{productId: string, rank: number}>} [options.ranking] Normalized sales ranking.
 * @param {number} [options.limit]
 * @returns {{ mode: "manual" | "automatic" | "none", products: Array }}
 */
export function selectBestSellers({ products, ranking = [], limit = BEST_SELLER_LIMIT }) {
  const visible = Array.isArray(products) ? products.filter((product) => product && product.id) : [];
  const size = Math.max(1, Math.trunc(limit) || BEST_SELLER_LIMIT);

  const picked = visible.filter((product) => product.isFeatured === true);
  if (picked.length) return { mode: BEST_SELLER_MODES.manual, products: picked.slice(0, size) };

  const byId = new Map(visible.map((product) => [product.id, product]));
  const seen = new Set();
  const ranked = [];
  for (const { productId } of normalizeBestSellerRanking(ranking)) {
    const product = byId.get(productId);
    if (!product || seen.has(productId)) continue;
    seen.add(productId);
    ranked.push(product);
    if (ranked.length === size) break;
  }
  if (ranked.length) return { mode: BEST_SELLER_MODES.automatic, products: ranked };

  return { mode: BEST_SELLER_MODES.none, products: visible.slice(0, size) };
}
