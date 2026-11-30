import { formatKobo } from "@nuede/domain/currency";
import { AlertTriangle, ArrowLeftRight, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";

import { mealPlanPath, storefrontPaths } from "../../../app/routePaths.js";
import { Button } from "../../../components/ui/Button.jsx";
import { InlineLoading } from "../../../components/ui/FeedbackStates.jsx";
import { Card } from "../../../components/ui/Surface.jsx";
import { AllergyGuidance } from "../../meal-plans/components/AllergyGuidance.jsx";
import { PlanPriceCard } from "../../meal-plans/components/PlanPrice.jsx";
import { StartDateField } from "../../meal-plans/components/StartDateField.jsx";
import { UnresolvedSlotsAlert } from "../../meal-plans/components/UnresolvedSlotsAlert.jsx";
import { CHECKOUT_QUOTE_STATUS } from "../../meal-plans/hooks/useMealPlanCheckoutQuote.js";
import { getAllergyGuidance } from "../../meal-plans/utils/mealPlanModel.js";
import { describeQuoteChange, mealsSwappedText, QUOTE_STATUS } from "../../meal-plans/utils/mealPlanQuoteModel.js";

/**
 * Shows that the plan's meals or price changed since the customer last
 * confirmed them: the new breakdown, the changed meals (when the earlier
 * quote is known) and a button to confirm the update before ordering.
 */
function QuoteChanged({ checkoutQuote, products, planName, disabled }) {
  const lines = describeQuoteChange(checkoutQuote.change, products);
  const { previousSubtotalKobo, nextSubtotalKobo, priceChanged } = checkoutQuote.change;
  return (
    <section id="checkout-meal-plan-quote-changed" tabIndex="-1" className="grid gap-3 rounded-control border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-brand-950 outline-none" aria-labelledby="checkout-meal-plan-quote-changed-title">
      <h3 id="checkout-meal-plan-quote-changed-title" className="flex items-center gap-2 font-semibold text-warning"><RefreshCw className="size-4" aria-hidden="true" />Your plan's meals or price changed</h3>
      <p>{priceChanged ? `The plan price is now ${formatKobo(nextSubtotalKobo)} (it was ${formatKobo(previousSubtotalKobo)}).` : priceChanged === false ? "The plan price is unchanged, but some meals changed." : "Please review the current meals and price before ordering."}</p>
      {lines.length ? (
        <ul className="list-disc space-y-1 pl-5">
          {lines.map((line) => <li key={line.key}><span className="font-semibold">{line.slot}:</span> {line.before ? `${line.before} → ` : ""}{line.after}</li>)}
        </ul>
      ) : null}
      <div className="rounded-control bg-surface p-3"><PlanPriceCard entry={{ status: QUOTE_STATUS.ok, quote: checkoutQuote.quote }} planName={planName} /></div>
      <Button onClick={checkoutQuote.confirm} disabled={disabled} className="w-full sm:w-auto">Confirm the updated plan</Button>
    </section>
  );
}

/**
 * Renders the meal-plan part of checkout: every blocking issue with how to fix
 * it, the start-date picker (always editable, required when the saved date has
 * expired), and the guidance tick for "other allergies". Changes are saved to
 * the meal-plan selection.
 *
 * Meal Plan v2: `checkoutQuote` (`useMealPlanCheckoutQuote`) holds the fresh
 * server quote fetched on load. This section shows the swaps summary ("3
 * meals swapped for your allergies"), a blocking alert when a slot can't be
 * made safe, a retry when the quote failed, and the reconfirm step when the
 * meals or price changed. The price breakdown with delivery × days is in the
 * order summary beside it (`CheckoutReview`).
 */
export function MealPlanCheckoutSection({ plan, selection, issues, range, disabled, checkoutQuote, products = [], onStartDateChange, onAcknowledgedChange }) {
  const guidance = getAllergyGuidance(plan, selection);
  const dateIssue = issues.find((issue) => issue.fix === "date");
  const planIssues = issues.filter((issue) => issue.fix === "plan");
  const quote = checkoutQuote?.quote ?? null;
  const swaps = quote ? quote.schedule.filter((item) => item.replaced).length : 0;
  const unresolved = quote?.unresolved ?? [];
  const listedIssues = issues.filter((issue) => issue.code !== "meal_plan_no_safe_alternative" && issue.code !== "meal_plan_quote_changed");
  return (
    <Card as="section" className="grid gap-5 p-5 sm:p-6" aria-labelledby="checkout-meal-plan-title">
      <div>
        <h2 id="checkout-meal-plan-title" className="font-display text-2xl text-brand-950">Your meal plan</h2>
        <p className="mt-1 text-sm text-muted">{plan.name} · {plan.shapeLabel}</p>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{quote ? `Plan price ${formatKobo(quote.subtotalKobo)}.${swaps ? ` ${mealsSwappedText(swaps)} for your allergies.` : ""}` : ""}</div>
      {checkoutQuote?.status === QUOTE_STATUS.loading ? <InlineLoading label="Checking your plan's meals and price…" /> : null}
      {checkoutQuote?.status === QUOTE_STATUS.error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-control border border-red-200 bg-red-50 p-4 text-sm text-danger" role="alert">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">We couldn't check your plan's meals and price. Your selections are still here.</span>
          <Button variant="secondary" size="small" onClick={() => checkoutQuote.retry()} disabled={disabled}>Try again</Button>
        </div>
      ) : null}
      <UnresolvedSlotsAlert unresolved={unresolved} />
      {unresolved.length ? <p className="-mt-3 text-sm"><Link className="font-semibold text-brand-700 underline underline-offset-4" to={mealPlanPath(plan.slug)}>Return to {plan.name}</Link> to change your answers, or <Link className="font-semibold text-brand-700 underline underline-offset-4" to={storefrontPaths.mealPlans}>choose another plan</Link>.</p> : null}
      {checkoutQuote?.status === CHECKOUT_QUOTE_STATUS.changed && !unresolved.length ? <QuoteChanged checkoutQuote={checkoutQuote} products={products} planName={plan.name} disabled={disabled} /> : null}
      {quote && swaps > 0 && !unresolved.length ? <p className="flex gap-2 rounded-control bg-brand-100 p-3 text-sm text-brand-950"><ArrowLeftRight className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{mealsSwappedText(swaps)} for your allergies. See “Day-by-day meals” in your order summary.</p> : null}
      {listedIssues.length ? (
        <div className="rounded-control border border-red-200 bg-red-50 p-4" role="alert" aria-labelledby="checkout-meal-plan-issues-title">
          <h3 id="checkout-meal-plan-issues-title" className="flex items-center gap-2 font-semibold text-danger"><AlertTriangle className="size-4" aria-hidden="true" />Before you can order</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-danger">{listedIssues.map((issue) => <li key={issue.code}>{issue.message}</li>)}</ul>
          {planIssues.length ? <div className="mt-3 flex flex-wrap gap-3"><Button to={storefrontPaths.mealPlans} variant="secondary" size="small">Choose another plan</Button></div> : null}
        </div>
      ) : null}
      <fieldset disabled={disabled} className="grid gap-5">
        <legend className="sr-only">Meal-plan start date and allergy guidance</legend>
        <StartDateField id="checkout-meal-plan-start-date" range={range} value={selection.startDate} error={dateIssue ? dateIssue.message : ""} onChange={onStartDateChange} />
        <AllergyGuidance guidance={guidance} planName={plan.name} acknowledged={selection.allergyAcknowledged} checkboxId="checkout-allergy-acknowledgement" onAcknowledgedChange={onAcknowledgedChange} headingLevel={3} />
      </fieldset>
      <p className="text-sm text-muted">Need to change your allergy answers? <Link className="font-semibold text-brand-700 underline underline-offset-4" to={mealPlanPath(plan.slug)}>Return to {plan.name}</Link>.</p>
    </Card>
  );
}
