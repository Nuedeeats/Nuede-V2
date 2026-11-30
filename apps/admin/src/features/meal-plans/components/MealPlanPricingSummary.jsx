import { formatKobo } from "@nuede/domain/currency";
import { AlertTriangle, Info } from "lucide-react";
import { Link } from "react-router-dom";

/**
 * Renders one priced breakdown (meals total, discount, customer price, cost
 * total and margin) with the pricing warnings. Admin-only: cost and margin
 * values must never be rendered by the storefront.
 */
export function PricingBreakdown({ price, priceLabel = "Customer price" }) {
  return <div className="grid gap-3">
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <div><dt className="text-xs text-muted">Meals total</dt><dd className="font-semibold text-brand-950">{formatKobo(price.mealsTotalKobo)}</dd></div>
      <div><dt className="text-xs text-muted">Discount</dt><dd className="font-semibold text-brand-950">{price.discountKobo > 0 ? `−${formatKobo(price.discountKobo)} (${price.discountLabel})` : "None"}</dd></div>
      <div><dt className="text-xs text-muted">{priceLabel}</dt><dd className="text-lg font-semibold text-brand-950">{formatKobo(price.subtotalKobo)}</dd></div>
      <div><dt className="text-xs text-muted">Cost total</dt><dd className="font-semibold text-brand-950">{price.costsAvailable ? formatKobo(price.costTotalKobo, "Missing cost prices") : "Unavailable"}</dd></div>
      <div><dt className="text-xs text-muted">Margin at {priceLabel.toLowerCase()}</dt><dd className="font-semibold text-brand-950">{price.marginLabel}</dd></div>
    </dl>
    {!price.costsAvailable ? <p className="text-xs text-warning">Cost prices could not be loaded, so this price ignores your minimum margin rule.</p> : null}
    {price.warnings.length ? <ul className="grid gap-2" aria-label="Pricing warnings">{price.warnings.map((warning) => <li key={warning.flag} className={`flex items-start gap-2 rounded-control border p-2.5 text-sm ${warning.tone === "warning" ? "border-warning/40 bg-amber-50 text-warning" : "border-line bg-canvas text-brand-950"}`}>
      {warning.tone === "warning" ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
      <span>{warning.message}{warning.link ? <> <Link to={warning.link.to} className="font-semibold underline underline-offset-2">{warning.link.label}</Link></> : null}</span>
    </li>)}</ul> : null}
  </div>;
}

/**
 * Renders a plan card's pricing preview for customers with no allergies, or
 * the reason it can't be priced yet. Labelled as admin-only.
 */
export function MealPlanPricingSummary({ pricing, loading = false }) {
  return <section className="grid gap-3 rounded-control border border-line bg-canvas p-3" aria-label="Plan pricing (no allergies)">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-sm font-semibold text-brand-950">Pricing (no allergies)</h3>
      <p className="text-xs text-muted">Cost and margin are visible to admins only.</p>
    </div>
    {loading ? <p className="text-sm text-muted" role="status">Calculating the price…</p>
      : pricing.state === "ready" ? <PricingBreakdown price={pricing} />
        : <p className={`text-sm ${pricing.needsAttention ? "text-warning" : "text-muted"}`}>{pricing.message}</p>}
  </section>;
}
