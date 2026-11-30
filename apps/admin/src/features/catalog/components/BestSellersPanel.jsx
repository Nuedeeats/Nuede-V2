import { BEST_SELLER_LIMIT, BEST_SELLER_MODES, BEST_SELLER_WINDOW_DAYS } from "@nuede/domain/best-sellers";
import { Star } from "lucide-react";

import { Panel, StatusBadge } from "../../../components/ui/AdminPrimitives.jsx";
import { Button } from "../../../components/ui/Button.jsx";

/** Explains where the home page best sellers currently come from. */
function ModeSummary({ preview, rankingQuery }) {
  if (preview.mode === BEST_SELLER_MODES.manual) {
    return <p className="mt-1 text-sm text-muted"><StatusBadge tone="success">Your picks</StatusBadge> <span className="ml-1">Customers see only the meals you picked, in menu order. Remove every pick to go back to automatic.</span></p>;
  }
  if (rankingQuery.isPending) return <p className="mt-1 text-sm text-muted">Checking recent sales…</p>;
  if (rankingQuery.isError) return <p className="mt-1 text-sm text-warning" role="status">Recent sales could not be loaded, so this preview may not match the home page.</p>;
  if (preview.mode === BEST_SELLER_MODES.automatic) {
    return <p className="mt-1 text-sm text-muted"><StatusBadge>Automatic</StatusBadge> <span className="ml-1">Ranked by quantity sold in the last {BEST_SELLER_WINDOW_DAYS} days. Pick meals below to override it.</span></p>;
  }
  return <p className="mt-1 text-sm text-muted"><StatusBadge>Automatic</StatusBadge> <span className="ml-1">No paid orders in the last {BEST_SELLER_WINDOW_DAYS} days yet, so the home page shows the first meals on the menu under its usual heading, not as best sellers. Pick meals below to show best sellers now.</span></p>;
}

/**
 * Admin preview and controls for the storefront's home page best sellers:
 * automatic from recent sales, or the admin's own picks when any are visible.
 */
export function BestSellersPanel({ preview, rankingQuery, pendingId = null, clearing = false, onUnpick, onClear }) {
  const manual = preview.mode === BEST_SELLER_MODES.manual;
  const showsBestSellers = preview.mode !== BEST_SELLER_MODES.none;
  return <Panel className="mt-4 p-4 sm:p-5" aria-labelledby="best-sellers-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id="best-sellers-heading" className="flex items-center gap-2 font-semibold text-brand-950"><Star className="size-4 text-brand-700" aria-hidden="true" />Best sellers on the home page</h2>
        <ModeSummary preview={preview} rankingQuery={rankingQuery} />
      </div>
      {preview.picks.length ? <Button size="small" variant="secondary" busy={clearing} disabled={clearing} onClick={onClear}>Go back to automatic</Button> : null}
    </div>
    {showsBestSellers && preview.products.length ? <ol className="mt-3 grid gap-2 sm:grid-cols-2" aria-label="Best sellers customers see">
      {preview.products.map((product, index) => <li key={product.id} className="flex items-center justify-between gap-3 rounded-control border border-line px-3 py-2">
        <span className="min-w-0 truncate text-sm text-brand-950"><span className="mr-2 font-semibold text-muted">{index + 1}.</span>{product.name}</span>
        {manual ? <Button size="small" variant="ghost" busy={pendingId === product.id} disabled={pendingId !== null} onClick={() => onUnpick(product)} aria-label={`Remove ${product.name} from best sellers`}>Remove</Button> : null}
      </li>)}
    </ol> : null}
    {preview.hiddenPicks.length ? <p className="mt-3 text-sm text-warning" role="status">Picked but not shown, because customers cannot see {preview.hiddenPicks.length === 1 ? "it" : "them"}: {preview.hiddenPicks.map((product) => product.name).join(", ")}.</p> : null}
    <p className="mt-3 text-xs text-muted">Use “Pick as best seller” on a meal below. Up to {BEST_SELLER_LIMIT} meals can be picked.</p>
  </Panel>;
}
