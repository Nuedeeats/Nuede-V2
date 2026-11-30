import { BEST_SELLER_MODES, selectBestSellers } from "@nuede/domain/best-sellers";
import { useMemo } from "react";

import { useBestSellerRanking } from "../../menu/hooks/useMenu.js";

/**
 * Chooses the home page best sellers from the live menu: the admin's picks
 * when any are visible, otherwise the recent sales ranking, otherwise the
 * first meals on the menu (mode "none", not labelled as best sellers).
 */
export function useBestSellers(menu) {
  const ranking = useBestSellerRanking();
  const selection = useMemo(
    () => selectBestSellers({ products: menu.data || [], ranking: ranking.data || [] }),
    [menu.data, ranking.data],
  );
  // Without picks, wait for the first ranking so the heading does not switch
  // from the plain fallback to "best sellers" a moment after loading.
  const waitingForRanking = selection.mode === BEST_SELLER_MODES.none && ranking.isPending;
  return { ...selection, isBestSellers: selection.mode !== BEST_SELLER_MODES.none, loading: menu.isPending || waitingForRanking };
}
