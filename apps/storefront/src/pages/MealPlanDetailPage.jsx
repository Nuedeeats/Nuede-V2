import { formatKobo } from "@nuede/domain/currency";
import { formatNutritionValue, NUTRITION_FIELDS } from "@nuede/domain/nutrition";
import { AlertTriangle, ArrowLeft, ArrowRight, Target } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { storefrontPaths } from "../app/routePaths.js";
import { Container } from "../components/layout/Container.jsx";
import { Button } from "../components/ui/Button.jsx";
import { ErrorState, LoadingState } from "../components/ui/FeedbackStates.jsx";
import { Badge, Card } from "../components/ui/Surface.jsx";
import { nutritionDisclaimer } from "../features/content/config/storefrontContent.js";
import { ProductImage } from "../features/menu/components/ProductImage.jsx";
import { AllergenChips } from "../features/meal-plans/components/AllergenChips.jsx";
import { AllergyFields } from "../features/meal-plans/components/AllergyFields.jsx";
import { AllergyGuidance } from "../features/meal-plans/components/AllergyGuidance.jsx";
import { PlanPriceCard } from "../features/meal-plans/components/PlanPrice.jsx";
import { PlanSchedule } from "../features/meal-plans/components/PlanSchedule.jsx";
import { StartDateField } from "../features/meal-plans/components/StartDateField.jsx";
import { UnresolvedSlotsAlert } from "../features/meal-plans/components/UnresolvedSlotsAlert.jsx";
import { kitchenCrossContactNote, swapExplanation } from "../features/meal-plans/config/mealPlanCopy.js";
import { useMealPlanQuotes } from "../features/meal-plans/hooks/useMealPlanQuotes.js";
import { useMealPlans } from "../features/meal-plans/hooks/useMealPlans.js";
import { useMealPlanSelection } from "../features/meal-plans/hooks/useMealPlanSelection.js";
import { useStartDateRange } from "../features/meal-plans/hooks/useStartDateRange.js";
import { allergyDraftFromAnswers, answersFromAllergyDraft } from "../features/meal-plans/utils/allergyDraft.js";
import { buildMealCatalog, previewPlanSubstitution } from "../features/meal-plans/utils/mealPlanCatalog.js";
import { allergenLabelList, formatPlanDateRange, getAllergyGuidance, isStartDateInRange, joinLabels } from "../features/meal-plans/utils/mealPlanModel.js";
import { mealsSwappedText, personalizePlan, QUOTE_STATUS, quoteToSubstitution, unresolvedMessageWithContact } from "../features/meal-plans/utils/mealPlanQuoteModel.js";
import { NotFoundPage } from "./NotFoundPage.jsx";

const emptyList = Object.freeze([]);
const loadingEntry = Object.freeze({ status: QUOTE_STATUS.loading });

/** Renders the plan's average daily nutrition with completeness markers. */
function AverageNutrition({ nutrition }) {
  if (!nutrition.hasAny) return <p className="text-sm text-muted">Nutrition information is unavailable for this plan.</p>;
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {NUTRITION_FIELDS.map(({ key, label }) => (
          <div key={key} className="rounded-control bg-canvas p-3"><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 font-semibold text-brand-950">{formatNutritionValue(key, nutrition[key])}{nutrition[`${key}Complete`] ? "" : "*"}</dd></div>
        ))}
      </dl>
      {!nutrition.isComplete ? <p className="mt-2 text-xs leading-5 text-warning">*Some nutrition information is missing, so these averages are estimates.</p> : null}
    </>
  );
}

/** Explains why a plan cannot be ordered right now, or returns null. */
function unavailableMessage(plan) {
  if (plan.availability === "sold_out") return `${plan.name} is sold out right now. Please check back soon or choose another plan.`;
  if (plan.availability === "unavailable") return plan.mealProblems.length ? "One of the meals in this plan is currently unavailable, so it can't be ordered right now." : `${plan.name} isn't available to order right now.`;
  return null;
}

/** Returns why "Continue to checkout" is disabled, or "" when it is enabled. */
function checkoutBlockedReason({ unresolved, quoteEntry, serverQuote }) {
  if (unresolved.length) return "You can't order this plan with your selected allergies. Please call our dietitian, change your answers or choose another plan.";
  if (quoteEntry.status === QUOTE_STATUS.error) return "We couldn't check this plan's price. Please retry the price before continuing.";
  if (!serverQuote) return "We're checking this plan's meals and price for your allergies…";
  return "";
}

/** Builds the polite announcement for price and swap results. */
function quoteAnnouncement({ serverQuote, personal }) {
  if (!serverQuote) return "";
  if (personal.unresolved.length) return unresolvedMessageWithContact(personal.unresolved);
  const swaps = personal.substitutionCount ? ` ${mealsSwappedText(personal.substitutionCount)} for your allergies.` : "";
  return `Plan price ${formatKobo(serverQuote.subtotalKobo)}.${swaps}`;
}

/**
 * Holds the order choices for one plan: start date, allergy answers and the
 * acknowledgement tick for "other allergies". Allergy answers are saved as
 * they change (which also resets any earlier acknowledgement and quote
 * signature), so the whole page re-quotes for them.
 *
 * Meal Plan v2: shows the price card from the server quote, a blocking alert
 * when a slot can't be made safe (checkout disabled, with the reason next to
 * the button), and saves the confirmed quote's signature with the plan, date
 * and answers when the customer continues to checkout.
 */
function MealPlanOrderPanel({ plan, personal, quoteEntry, serverQuote, updating, onRetryQuote, selection, update, range, startDate, onStartDateChange }) {
  const navigate = useNavigate();
  const samePlan = selection.mealPlanId === plan.id;
  const [allergyDraft, setAllergyDraft] = useState(() => allergyDraftFromAnswers(selection, Boolean(selection.goal)));
  const [acknowledged, setAcknowledged] = useState(samePlan && selection.allergyAcknowledged);
  const [errors, setErrors] = useState({});
  const answers = answersFromAllergyDraft(allergyDraft);
  const guidance = getAllergyGuidance(plan, answers);
  const blocked = unavailableMessage(plan);
  const blockedReason = checkoutBlockedReason({ unresolved: personal.unresolved, quoteEntry, serverQuote });

  /** Saves new allergy answers; the acknowledgement must be given again. */
  function changeAllergies(nextDraft) {
    setAllergyDraft(nextDraft);
    setAcknowledged(false);
    setErrors((current) => ({ ...current, acknowledgement: "" }));
    update(answersFromAllergyDraft(nextDraft));
  }

  /** Validates the choices, saves the selection with the quote signature and opens checkout. */
  function continueToCheckout() {
    if (blockedReason) return;
    const nextErrors = {};
    if (!isStartDateInRange(startDate, range)) nextErrors.startDate = "Choose a start date from tomorrow up to 30 days ahead.";
    if (guidance.required && !acknowledged) nextErrors.acknowledgement = "Tick the box to confirm you've read the guidance about your other allergies.";
    setErrors(nextErrors);
    if (nextErrors.startDate) { document.getElementById("meal-plan-start-date")?.focus(); return; }
    if (nextErrors.acknowledgement) { document.getElementById("meal-plan-allergy-acknowledgement")?.focus(); return; }
    update({ mealPlanId: plan.id, startDate, ...answers, allergyAcknowledged: guidance.required && acknowledged, quoteSignature: serverQuote.quoteSignature });
    navigate(`${storefrontPaths.checkout}?source=meal-plan`);
  }

  return (
    <Card as="section" className="grid gap-5 p-5 sm:p-6" aria-labelledby="meal-plan-order-title">
      <div>
        <h2 id="meal-plan-order-title" className="font-display text-2xl text-brand-950">Order this plan</h2>
        <p className="mt-1 text-sm text-muted">{plan.shapeLabel}</p>
      </div>
      {blocked ? null : <UnresolvedSlotsAlert id="meal-plan-unresolved" unresolved={personal.unresolved} />}
      <PlanPriceCard entry={quoteEntry} onRetry={onRetryQuote} planName={plan.name} updating={updating} />
      {personal.substitutionCount > 0 && !personal.unresolved.length ? <p className="rounded-control bg-brand-100 p-3 text-sm text-brand-950">{mealsSwappedText(personal.substitutionCount)} for your allergies. They're marked “Swapped” in the day-by-day menu.</p> : null}
      <div className="sr-only" role="status" aria-live="polite">{quoteAnnouncement({ serverQuote, personal })}</div>
      {blocked ? <p className="flex gap-2 rounded-control bg-amber-50 p-3 text-sm leading-6 text-warning" role="status"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{blocked}</p> : (
        <>
          <StartDateField id="meal-plan-start-date" range={range} value={startDate} error={errors.startDate} onChange={(value) => { onStartDateChange(value); setErrors((current) => ({ ...current, startDate: "" })); }} />
          {isStartDateInRange(startDate, range) ? <p className="-mt-3 text-sm text-muted">Your plan runs {formatPlanDateRange(startDate, plan.durationDays)}.</p> : null}
          <AllergyFields idPrefix="meal-plan-detail-allergy" value={allergyDraft} onChange={changeAllergies} legend="Your allergies" compact note={kitchenCrossContactNote} />
          <AllergyGuidance guidance={guidance} planName={plan.name} acknowledged={acknowledged} checkboxId="meal-plan-allergy-acknowledgement" error={errors.acknowledgement} onAcknowledgedChange={(checked) => { setAcknowledged(checked); setErrors((current) => ({ ...current, acknowledgement: "" })); }} headingLevel={3} />
          <div className="grid gap-2">
            <Button size="large" className="w-full" onClick={continueToCheckout} disabled={Boolean(blockedReason)} aria-describedby={blockedReason ? "meal-plan-checkout-blocked" : undefined}>Continue to checkout<ArrowRight className="size-4" aria-hidden="true" /></Button>
            {blockedReason ? <p id="meal-plan-checkout-blocked" className={`text-sm leading-6 ${personal.unresolved.length ? "font-semibold text-danger" : "text-muted"}`}>{blockedReason}</p> : null}
          </div>
          <p className="text-xs leading-5 text-muted">You'll add delivery details and choose how to pay at checkout. We confirm the plan, its price and your delivery fee before your order is placed.</p>
        </>
      )}
    </Card>
  );
}

/**
 * Renders one published plan at `/meal-plans/:slug`: description, goal, the
 * day-by-day menu, daily and average nutrition, allergens, and the order
 * panel. Unknown or unpublished slugs render the Not Found page.
 *
 * Meal Plan v2: the plan is personalised for the customer's selected
 * allergens. The browser previews swaps instantly with the shared engine;
 * the server quote replaces the preview when it arrives, and wins if they
 * ever differ. The price only ever comes from the server quote.
 */
export function MealPlanDetailPage() {
  const { slug = "" } = useParams();
  const { plans, isPending, isError, refetch, menuQuery } = useMealPlans();
  const { selection, ready, update } = useMealPlanSelection();
  const range = useStartDateRange();
  const [dateChoice, setDateChoice] = useState({ planId: null, date: null });
  const plan = plans.find((item) => item.slug === slug) || null;
  const products = menuQuery.data || emptyList;
  const allergies = selection.allergies;
  const catalog = useMemo(() => buildMealCatalog(products), [products]);
  const quotes = useMealPlanQuotes(plan ? [plan.id] : emptyList, allergies, { enabled: Boolean(plan) });
  const quoteEntry = plan ? quotes.entry(plan.id) : loadingEntry;
  const serverQuote = quoteEntry.status === QUOTE_STATUS.ok && quotes.isCurrent ? quoteEntry.quote : null;
  const preview = useMemo(() => (plan ? previewPlanSubstitution(plan, catalog, allergies) : null), [plan, catalog, allergies]);
  // The server quote replaces the instant preview as soon as it arrives.
  const substitution = useMemo(() => (serverQuote ? quoteToSubstitution(serverQuote) : preview), [serverQuote, preview]);
  const personal = useMemo(() => (plan ? personalizePlan(plan, products, substitution) : null), [plan, products, substitution]);

  if (isPending && !plan) return <Container className="py-16"><LoadingState title="Loading meal plan" message="Checking the plan and its meals." /></Container>;
  if (isError && !plan) return <Container className="py-16"><ErrorState title="We couldn't load this meal plan" message="Please check your connection and try again." action={<Button onClick={() => refetch()}>Try again</Button>} /></Container>;
  if (!plan) return <NotFoundPage />;

  // The customer's choice on this page wins, then a saved date for this plan, then tomorrow.
  const savedDate = selection.mealPlanId === plan.id && isStartDateInRange(selection.startDate, range) ? selection.startDate : null;
  const startDate = (dateChoice.planId === plan.id ? dateChoice.date : null) ?? savedDate ?? range?.min ?? null;
  const previewStart = isStartDateInRange(startDate, range) ? startDate : null;
  const selectedLabels = allergenLabelList(allergies);
  const updatingPrice = quoteEntry.status === QUOTE_STATUS.ok && !quotes.isCurrent;

  return (
    <Container className="pb-section pt-[clamp(2rem,5vw,4rem)]">
      <Link to={storefrontPaths.mealPlans} className="label-caps inline-flex min-h-11 items-center gap-2 text-micro font-medium text-brand-700 transition-colors hover:text-brand-950"><ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" />All meal plans</Link>
      <div className="mt-8 grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_24rem] xl:gap-16">
        <div className="min-w-0 space-y-8">
          <header>
            <p className="eyebrow text-brand-700">Meal plan</p>
            <h1 className="mt-6 font-display text-display-lg tracking-display text-brand-950">{plan.name}</h1>
            {plan.tagline ? <p className="mt-6 text-lg font-light leading-8 text-muted">{plan.tagline}</p> : null}
            <div className="mt-6 flex flex-wrap gap-2">
              {plan.availability === "sold_out" ? <Badge tone="warning">Sold out</Badge> : null}
              {plan.availability === "unavailable" ? <Badge tone="neutral">Currently unavailable</Badge> : null}
              <Badge>{plan.shapeLabel}</Badge>
              {personal.substitutionCount > 0 && !personal.unresolved.length ? <Badge tone="success">Adjusted for your allergies</Badge> : null}
            </div>
          </header>
          <ProductImage src={plan.imageUrl} alt={plan.name} className="rounded-card" eager />
          <section aria-labelledby="meal-plan-about-title">
            <h2 id="meal-plan-about-title" className="font-display text-2xl text-brand-950">About this plan</h2>
            {plan.goalLabels.length ? <p className="mt-3 flex items-start gap-2 text-sm font-semibold text-brand-700"><Target className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span>Goal: {plan.goalLabels.join(" · ")}</span></p> : null}
            <p className="mt-3 max-w-3xl text-base leading-8 text-muted">{plan.description}</p>
          </section>
          <section aria-labelledby="meal-plan-nutrition-title">
            <h2 id="meal-plan-nutrition-title" className="font-display text-2xl text-brand-950">Average nutrition per day</h2>
            <div className="mt-4"><AverageNutrition nutrition={personal.nutrition.averageDaily} /></div>
          </section>
          <section aria-labelledby="meal-plan-allergens-title">
            <h2 id="meal-plan-allergens-title" className="font-display text-2xl text-brand-950">Allergens</h2>
            {selectedLabels.length ? (
              <p className="mt-2 text-sm leading-6 text-muted">
                {personal.unresolved.length
                  ? "Some meals in this plan can't be made safe for your selected allergies. They're marked in the day-by-day menu."
                  : `Shown for your plan after swaps. Your selected allergens (${joinLabels(selectedLabels)}) have been removed.`}
              </p>
            ) : null}
            <div className="mt-3"><AllergenChips allergens={personal.allergens} highlight={allergies} unconfirmed={personal.hasUnconfirmedAllergens} /></div>
          </section>
          <section aria-labelledby="meal-plan-menu-title">
            <h2 id="meal-plan-menu-title" className="font-display text-2xl text-brand-950">Day-by-day menu</h2>
            <p className="mt-2 text-sm leading-6 text-muted">{swapExplanation} *Nutrition marked with an asterisk is incomplete.</p>
            <div className="mt-4"><PlanSchedule plan={personal} startDate={previewStart} /></div>
          </section>
          <p className="max-w-3xl text-xs leading-6 text-muted">{nutritionDisclaimer}</p>
        </div>
        <div className="lg:sticky lg:top-28">
          <MealPlanOrderPanel
            key={`${plan.id}-${ready ? "saved" : "initial"}`}
            plan={plan}
            personal={personal}
            quoteEntry={quoteEntry}
            serverQuote={serverQuote}
            updating={updatingPrice}
            onRetryQuote={() => quotes.refetch()}
            selection={selection}
            update={update}
            range={range}
            startDate={startDate}
            onStartDateChange={(date) => setDateChoice({ planId: plan.id, date })}
          />
        </div>
      </div>
    </Container>
  );
}
