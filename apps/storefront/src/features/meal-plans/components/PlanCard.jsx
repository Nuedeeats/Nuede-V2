import { AlertTriangle, ArrowLeftRight, ArrowRight, Target } from "lucide-react";

import { mealPlanPath } from "../../../app/routePaths.js";
import { Button } from "../../../components/ui/Button.jsx";
import { Badge, Card } from "../../../components/ui/Surface.jsx";
import { ProductImage } from "../../menu/components/ProductImage.jsx";
import { listPriceSwapNote } from "../config/mealPlanCopy.js";
import { adjustedForAllergiesText, caloriesAndProtein } from "../utils/mealPlanModel.js";
import { AllergenChips } from "./AllergenChips.jsx";
import { PlanListPrice } from "./PlanPrice.jsx";

/**
 * Renders one published plan: image, name, goal, tagline, price, length and
 * slots, average calories and protein per day, and its allergens. Sold-out
 * and currently unavailable plans show their state but stay browsable.
 *
 * Meal Plan v2: the price comes from the server quote with no allergies
 * (`priceEntry` from `useMealPlanQuotes`; never the old fixed price).
 * `resolution` is the browser swap preview for the customer's allergies
 * (`{ unresolvedCount, substitutionCount }`): the card says when the plan is
 * adjusted by swaps, or when a slot can't be made safe.
 */
export function PlanCard({ plan, priceEntry, onRetryPrice, resolution = null, recommended = false, headingLevel = 3 }) {
  const Heading = `h${headingLevel}`;
  const headingId = `plan-card-${plan.id}`;
  const swapped = resolution && resolution.unresolvedCount === 0 && resolution.substitutionCount > 0;
  const blocked = resolution && resolution.unresolvedCount > 0;
  return (
    <Card className="image-zoom flex h-full flex-col overflow-hidden" aria-labelledby={headingId}>
      <ProductImage src={plan.imageUrl} alt={plan.name} className="rounded-none" />
      <div className="flex flex-1 flex-col p-6 sm:p-8">
        <div className="flex flex-wrap gap-2">
          {recommended ? <Badge tone="success">Recommended for you</Badge> : null}
          {plan.availability === "sold_out" ? <Badge tone="warning">Sold out</Badge> : null}
          {plan.availability === "unavailable" ? <Badge tone="neutral">Currently unavailable</Badge> : null}
        </div>
        <Heading id={headingId} className="mt-5 font-display text-[1.75rem] leading-tight text-brand-950">{plan.name}</Heading>
        {plan.goalLabels.length ? <p className="mt-2 flex items-start gap-2 text-sm font-medium text-brand-700"><Target className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span><span className="sr-only">Goal: </span>{plan.goalLabels.join(" · ")}</span></p> : null}
        {plan.tagline ? <p className="mt-2 text-sm leading-6 text-muted">{plan.tagline}</p> : null}
        <dl className="mt-6 grid gap-2.5 border-t border-line pt-5 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Price</dt><dd><PlanListPrice entry={priceEntry} onRetry={onRetryPrice} planName={plan.name} /></dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Plan</dt><dd className="text-right font-semibold text-brand-950">{plan.shapeLabel}</dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Average per day</dt><dd className="text-right font-semibold text-brand-950">{caloriesAndProtein(plan.nutrition.averageDaily)}</dd></div>
        </dl>
        <div className="mt-4"><AllergenChips allergens={plan.allergens} unconfirmed={plan.hasUnconfirmedAllergens} label={swapped || blocked ? "Standard plan contains" : "Contains"} /></div>
        {swapped ? (
          <div className="mt-4 rounded-control bg-brand-100 p-3 text-sm leading-6 text-brand-950">
            <p className="flex gap-2 font-semibold"><ArrowLeftRight className="mt-1 size-4 shrink-0" aria-hidden="true" />{adjustedForAllergiesText(resolution.substitutionCount)}</p>
            <p className="mt-1 text-xs text-muted">{listPriceSwapNote}</p>
          </div>
        ) : null}
        {blocked ? <p className="mt-4 flex gap-2 rounded-control bg-red-50 p-3 text-sm font-semibold leading-6 text-danger"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />We can't make every meal in this plan safe for your allergies. Open the plan for details.</p> : null}
        <div className="mt-auto pt-8">
          <Button to={mealPlanPath(plan.slug)} variant={recommended ? "primary" : "secondary"} className="w-full">View plan<span className="sr-only"> {plan.name}</span><ArrowRight className="size-4" aria-hidden="true" /></Button>
        </div>
      </div>
    </Card>
  );
}
