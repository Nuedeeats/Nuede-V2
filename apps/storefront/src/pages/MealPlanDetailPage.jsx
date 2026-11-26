import { formatKobo } from "@nuede/domain/currency";
import { formatNutritionValue, NUTRITION_FIELDS } from "@nuede/domain/nutrition";
import { AlertTriangle, ArrowLeft, ArrowRight, Target } from "lucide-react";
import { useState } from "react";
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
import { PlanSchedule } from "../features/meal-plans/components/PlanSchedule.jsx";
import { StartDateField } from "../features/meal-plans/components/StartDateField.jsx";
import { useMealPlans } from "../features/meal-plans/hooks/useMealPlans.js";
import { useMealPlanSelection } from "../features/meal-plans/hooks/useMealPlanSelection.js";
import { useStartDateRange } from "../features/meal-plans/hooks/useStartDateRange.js";
import { allergyDraftFromAnswers, answersFromAllergyDraft } from "../features/meal-plans/utils/allergyDraft.js";
import { formatPlanDateRange, getAllergyGuidance, isStartDateInRange } from "../features/meal-plans/utils/mealPlanModel.js";
import { NotFoundPage } from "./NotFoundPage.jsx";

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

/**
 * Holds the order choices for one plan: start date, allergy answers and the
 * acknowledgement tick. Allergy answers are saved as they change (which also
 * resets any earlier acknowledgement). "Continue to checkout" saves the plan,
 * date and acknowledgement together, then opens meal-plan checkout. The start
 * date is owned by the page so the day-by-day menu shows the chosen dates.
 */
function MealPlanOrderPanel({ plan, selection, update, range, startDate, onStartDateChange }) {
  const navigate = useNavigate();
  const samePlan = selection.mealPlanId === plan.id;
  const [allergyDraft, setAllergyDraft] = useState(() => allergyDraftFromAnswers(selection, Boolean(selection.goal)));
  const [acknowledged, setAcknowledged] = useState(samePlan && selection.allergyAcknowledged);
  const [errors, setErrors] = useState({});
  const answers = answersFromAllergyDraft(allergyDraft);
  const guidance = getAllergyGuidance(plan, answers);
  const blocked = unavailableMessage(plan);

  /** Saves new allergy answers; the acknowledgement must be given again. */
  function changeAllergies(nextDraft) {
    setAllergyDraft(nextDraft);
    setAcknowledged(false);
    setErrors((current) => ({ ...current, acknowledgement: "" }));
    update(answersFromAllergyDraft(nextDraft));
  }

  /** Validates the choices, saves the selection and opens checkout. */
  function continueToCheckout() {
    const nextErrors = {};
    if (!isStartDateInRange(startDate, range)) nextErrors.startDate = "Choose a start date from tomorrow up to 30 days ahead.";
    if (guidance.required && !acknowledged) nextErrors.acknowledgement = "Tick the box to confirm you've read the allergy guidance.";
    setErrors(nextErrors);
    if (nextErrors.startDate) { document.getElementById("meal-plan-start-date")?.focus(); return; }
    if (nextErrors.acknowledgement) { document.getElementById("meal-plan-allergy-acknowledgement")?.focus(); return; }
    update({ mealPlanId: plan.id, startDate, ...answers, allergyAcknowledged: guidance.required && acknowledged });
    navigate(`${storefrontPaths.checkout}?source=meal-plan`);
  }

  return (
    <Card as="section" className="grid gap-5 p-5 sm:p-6" aria-labelledby="meal-plan-order-title">
      <div>
        <h2 id="meal-plan-order-title" className="font-display text-2xl text-brand-950">Order this plan</h2>
        <p className="mt-1 font-display text-3xl text-brand-950">{plan.priceKobo === null ? "Price unavailable" : formatKobo(plan.priceKobo)}</p>
        <p className="mt-1 text-sm text-muted">{plan.shapeLabel} · plus delivery for each day at checkout</p>
      </div>
      {blocked ? <p className="flex gap-2 rounded-control bg-amber-50 p-3 text-sm leading-6 text-warning" role="status"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{blocked}</p> : (
        <>
          <StartDateField id="meal-plan-start-date" range={range} value={startDate} error={errors.startDate} onChange={(value) => { onStartDateChange(value); setErrors((current) => ({ ...current, startDate: "" })); }} />
          {isStartDateInRange(startDate, range) ? <p className="-mt-3 text-sm text-muted">Your plan runs {formatPlanDateRange(startDate, plan.durationDays)}.</p> : null}
          <AllergyFields idPrefix="meal-plan-detail-allergy" value={allergyDraft} onChange={changeAllergies} legend="Your allergies" compact />
          <AllergyGuidance guidance={guidance} planName={plan.name} acknowledged={acknowledged} checkboxId="meal-plan-allergy-acknowledgement" error={errors.acknowledgement} onAcknowledgedChange={(checked) => { setAcknowledged(checked); setErrors((current) => ({ ...current, acknowledgement: "" })); }} headingLevel={3} />
          <Button size="large" className="w-full" onClick={continueToCheckout}>Continue to checkout<ArrowRight className="size-4" aria-hidden="true" /></Button>
          <p className="text-xs leading-5 text-muted">You'll add delivery details and choose how to pay at checkout. We confirm the plan, its price and your delivery fee before your order is placed.</p>
        </>
      )}
    </Card>
  );
}

/**
 * Renders one published plan at `/meal-plans/:slug`: description, price, goal,
 * the full read-only day-by-day menu, daily and average nutrition, allergens,
 * and the order panel. Unknown or unpublished slugs render the Not Found page.
 */
export function MealPlanDetailPage() {
  const { slug = "" } = useParams();
  const { plans, isPending, isError, refetch } = useMealPlans();
  const { selection, ready, update } = useMealPlanSelection();
  const range = useStartDateRange();
  const [dateChoice, setDateChoice] = useState({ planId: null, date: null });
  const plan = plans.find((item) => item.slug === slug) || null;

  if (isPending && !plan) return <Container className="py-16"><LoadingState title="Loading meal plan" message="Checking the plan and its meals." /></Container>;
  if (isError && !plan) return <Container className="py-16"><ErrorState title="We couldn't load this meal plan" message="Please check your connection and try again." action={<Button onClick={() => refetch()}>Try again</Button>} /></Container>;
  if (!plan) return <NotFoundPage />;

  const conflicts = getAllergyGuidance(plan, selection).conflicts;
  // The customer's choice on this page wins, then a saved date for this plan, then tomorrow.
  const savedDate = selection.mealPlanId === plan.id && isStartDateInRange(selection.startDate, range) ? selection.startDate : null;
  const startDate = (dateChoice.planId === plan.id ? dateChoice.date : null) ?? savedDate ?? range?.min ?? null;
  const previewStart = isStartDateInRange(startDate, range) ? startDate : null;

  return (
    <Container className="py-10 sm:py-14 lg:py-18">
      <Link to={storefrontPaths.mealPlans} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-700"><ArrowLeft className="size-4" aria-hidden="true" />All meal plans</Link>
      <div className="mt-4 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-8">
          <header>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-700">Meal plan</p>
            <h1 className="mt-3 font-display text-4xl leading-[1.05] text-brand-950 sm:text-5xl">{plan.name}</h1>
            {plan.tagline ? <p className="mt-3 text-lg leading-7 text-muted">{plan.tagline}</p> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              {plan.availability === "sold_out" ? <Badge tone="warning">Sold out</Badge> : null}
              {plan.availability === "unavailable" ? <Badge tone="neutral">Currently unavailable</Badge> : null}
              <Badge>{plan.shapeLabel}</Badge>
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
            <div className="mt-4"><AverageNutrition nutrition={plan.nutrition.averageDaily} /></div>
          </section>
          <section aria-labelledby="meal-plan-allergens-title">
            <h2 id="meal-plan-allergens-title" className="font-display text-2xl text-brand-950">Allergens</h2>
            <div className="mt-3"><AllergenChips allergens={plan.allergens} highlight={conflicts} unconfirmed={plan.hasUnconfirmedAllergens} /></div>
          </section>
          <section aria-labelledby="meal-plan-menu-title">
            <h2 id="meal-plan-menu-title" className="font-display text-2xl text-brand-950">Day-by-day menu</h2>
            <p className="mt-2 text-sm leading-6 text-muted">Plans are fixed, so meals can't be swapped. *Nutrition marked with an asterisk is incomplete.</p>
            <div className="mt-4"><PlanSchedule plan={plan} startDate={previewStart} /></div>
          </section>
          <p className="max-w-3xl text-xs leading-6 text-muted">{nutritionDisclaimer}</p>
        </div>
        <div className="lg:sticky lg:top-24">
          <MealPlanOrderPanel key={`${plan.id}-${ready ? "saved" : "initial"}`} plan={plan} selection={selection} update={update} range={range} startDate={startDate} onStartDateChange={(date) => setDateChoice({ planId: plan.id, date })} />
        </div>
      </div>
    </Container>
  );
}
