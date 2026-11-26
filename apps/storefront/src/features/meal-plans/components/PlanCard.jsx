import { formatKobo } from "@nuede/domain/currency";
import { AlertTriangle, ArrowRight, Target } from "lucide-react";

import { mealPlanPath } from "../../../app/routePaths.js";
import { Button } from "../../../components/ui/Button.jsx";
import { Badge, Card } from "../../../components/ui/Surface.jsx";
import { ProductImage } from "../../menu/components/ProductImage.jsx";
import { allergenLabelList, caloriesAndProtein, joinLabels } from "../utils/mealPlanModel.js";
import { AllergenChips } from "./AllergenChips.jsx";

/**
 * Renders one published plan: image, name, goal, tagline, price, length and
 * slots, average calories and protein per day, and its allergens. A plan that
 * contains a declared allergen (`conflicts`) shows a text warning; sold-out
 * and currently unavailable plans show their state but stay browsable.
 */
export function PlanCard({ plan, conflicts = [], recommended = false, headingLevel = 3 }) {
  const Heading = `h${headingLevel}`;
  const headingId = `plan-card-${plan.id}`;
  return (
    <Card className="flex h-full flex-col overflow-hidden" aria-labelledby={headingId}>
      <ProductImage src={plan.imageUrl} alt={plan.name} className="rounded-none" />
      <div className="flex flex-1 flex-col p-5 sm:p-6">
        <div className="flex flex-wrap gap-2">
          {recommended ? <Badge tone="success">Recommended for you</Badge> : null}
          {plan.availability === "sold_out" ? <Badge tone="warning">Sold out</Badge> : null}
          {plan.availability === "unavailable" ? <Badge tone="neutral">Currently unavailable</Badge> : null}
        </div>
        <Heading id={headingId} className="mt-3 font-display text-2xl text-brand-950">{plan.name}</Heading>
        {plan.goalLabels.length ? <p className="mt-2 flex items-start gap-2 text-sm font-semibold text-brand-700"><Target className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span><span className="sr-only">Goal: </span>{plan.goalLabels.join(" · ")}</span></p> : null}
        {plan.tagline ? <p className="mt-2 text-sm leading-6 text-muted">{plan.tagline}</p> : null}
        <dl className="mt-4 grid gap-2 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Price</dt><dd className="font-semibold text-brand-950">{plan.priceKobo === null ? "Price unavailable" : formatKobo(plan.priceKobo)}</dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Plan</dt><dd className="text-right font-semibold text-brand-950">{plan.shapeLabel}</dd></div>
          <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted">Average per day</dt><dd className="text-right font-semibold text-brand-950">{caloriesAndProtein(plan.nutrition.averageDaily)}</dd></div>
        </dl>
        <div className="mt-4"><AllergenChips allergens={plan.allergens} highlight={conflicts} unconfirmed={plan.hasUnconfirmedAllergens} /></div>
        {conflicts.length ? <p className="mt-4 flex gap-2 rounded-control bg-red-50 p-3 text-sm font-semibold leading-6 text-danger"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />Allergy warning: contains {joinLabels(allergenLabelList(conflicts))}, which you told us you're allergic to.</p> : null}
        <div className="mt-auto pt-5">
          <Button to={mealPlanPath(plan.slug)} variant={recommended ? "primary" : "secondary"} className="w-full">View plan<span className="sr-only"> {plan.name}</span><ArrowRight className="size-4" aria-hidden="true" /></Button>
        </div>
      </div>
    </Card>
  );
}
