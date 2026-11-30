import { RotateCcw } from "lucide-react";

import { Button } from "../../../components/ui/Button.jsx";
import { deliveryAtCheckoutNote } from "../config/mealPlanCopy.js";
import { priceCardModel, QUOTE_STATUS } from "../utils/mealPlanQuoteModel.js";

/** Renders a neutral placeholder bar while a server quote loads. */
function PriceSkeleton({ className = "h-5 w-28" }) {
  return <span className={`inline-block animate-pulse rounded bg-line motion-reduce:animate-none ${className}`} aria-hidden="true" />;
}

/** Renders "Price unavailable" with a retry button. Never an old fixed price. */
function PriceUnavailable({ onRetry, planName }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      <span className="font-semibold text-brand-950">Price unavailable</span>
      {onRetry ? <Button variant="ghost" size="small" onClick={onRetry}><RotateCcw className="size-3.5" aria-hidden="true" />Retry<span className="sr-only"> the price of {planName}</span></Button> : null}
    </span>
  );
}

/**
 * Renders a plan's list price from its server quote (`entry` from
 * `useMealPlanQuotes`): the plan price, plus the meals total struck through
 * and "Save ₦X" when there is a discount. Shows a skeleton while loading and
 * "Price unavailable" with a retry button when the quote failed.
 */
export function PlanListPrice({ entry, onRetry, planName }) {
  if (entry.status === QUOTE_STATUS.loading) return <span className="inline-flex items-center"><PriceSkeleton /><span className="sr-only">Loading price</span></span>;
  if (entry.status !== QUOTE_STATUS.ok) return <PriceUnavailable onRetry={onRetry} planName={planName} />;
  const model = priceCardModel(entry.quote);
  return (
    <span className="inline-flex flex-wrap items-baseline justify-end gap-x-2 gap-y-1 text-right">
      <span className="font-semibold text-brand-950">{model.planPrice}</span>
      {model.showDiscount ? (
        <>
          <s className="text-xs text-muted"><span className="sr-only">Meals total </span>{model.mealsTotal}</s>
          <span className="text-xs font-semibold text-success">{model.saving}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * Renders the plan page price card: Meals total; Meal plan discount (−₦X,
 * Y%), hidden when there is no discount; the plan price; then the delivery
 * note. `updating` dims the values while a newer quote loads.
 */
export function PlanPriceCard({ entry, onRetry, planName, updating = false }) {
  if (entry.status === QUOTE_STATUS.loading) {
    return (
      <div className="grid gap-2" aria-busy="true">
        <p className="sr-only">Loading this plan's price</p>
        <PriceSkeleton className="h-4 w-40" />
        <PriceSkeleton className="h-8 w-36" />
        <p className="text-sm text-muted">{deliveryAtCheckoutNote}</p>
      </div>
    );
  }
  if (entry.status !== QUOTE_STATUS.ok) {
    return (
      <div className="grid gap-2">
        <p className="text-sm text-muted">We couldn't check this plan's price right now.</p>
        <PriceUnavailable onRetry={onRetry} planName={planName} />
      </div>
    );
  }
  const model = priceCardModel(entry.quote);
  return (
    <div className={updating ? "opacity-60 transition-opacity" : ""}>
      <dl className="grid gap-2 text-sm">
        <div className="flex justify-between gap-4"><dt className="text-muted">Meals total</dt><dd className="font-semibold text-brand-950">{model.mealsTotal}</dd></div>
        {model.showDiscount ? <div className="flex justify-between gap-4"><dt className="text-muted">Meal plan discount ({model.discountPercent})</dt><dd className="font-semibold text-success">{model.discount}</dd></div> : null}
        <div className="flex items-baseline justify-between gap-4 border-t border-line pt-2"><dt className="font-semibold text-brand-950">Plan price</dt><dd className="font-display text-3xl text-brand-950">{model.planPrice}</dd></div>
      </dl>
      <p className="mt-2 text-sm text-muted">{deliveryAtCheckoutNote}</p>
      {updating ? <p className="mt-1 text-xs text-muted">Updating the price for your allergies…</p> : null}
    </div>
  );
}
