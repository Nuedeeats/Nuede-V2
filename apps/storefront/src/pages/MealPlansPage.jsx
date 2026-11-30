import { useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";

import { storefrontPaths } from "../app/routePaths.js";
import { Container } from "../components/layout/Container.jsx";
import { Button } from "../components/ui/Button.jsx";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/FeedbackStates.jsx";
import { PageHeader } from "../components/ui/Surface.jsx";
import { nutritionDisclaimer } from "../features/content/config/storefrontContent.js";
import { plansListIntro } from "../features/meal-plans/config/mealPlanCopy.js";
import { PlanCard } from "../features/meal-plans/components/PlanCard.jsx";
import { PlanQuiz } from "../features/meal-plans/components/PlanQuiz.jsx";
import { PlanRecommendation } from "../features/meal-plans/components/PlanRecommendation.jsx";
import { useMealPlans } from "../features/meal-plans/hooks/useMealPlans.js";
import { useMealPlanQuotes } from "../features/meal-plans/hooks/useMealPlanQuotes.js";
import { useMealPlanSelection } from "../features/meal-plans/hooks/useMealPlanSelection.js";
import { buildMealCatalog, previewPlanSubstitution, resolutionSummary } from "../features/meal-plans/utils/mealPlanCatalog.js";
import { needsDietitian, recommendForAnswers } from "../features/meal-plans/utils/mealPlanModel.js";

const noAllergies = Object.freeze([]);

/**
 * Renders the meal plans page: the two-question quiz, the safe recommendation
 * (or dietitian guidance when no plan can be made safe), and every published
 * plan. Meal Plan v2: allergen swaps are previewed instantly in the browser
 * with the shared engine against the cached menu, and every plan's price is
 * the server quote with no allergies (one batch request), never a fixed price.
 * The full plan list only appears once the quiz is answered or skipped, so
 * customers meet the questions first. With no published plans it says the plans are
 * being prepared.
 */
export function MealPlansPage() {
  const { plans, isPending, isError, refetch, menuQuery } = useMealPlans();
  const { selection, ready, update } = useMealPlanSelection();
  const [view, setView] = useState(null);
  const [skipped, setSkipped] = useState(false);
  const resultHeadingRef = useRef(null);
  const allPlansHeadingRef = useRef(null);
  // Customers who have answered before go straight to their result.
  const currentView = view ?? (ready && selection.goal ? "result" : "quiz");
  const answers = useMemo(() => ({ goal: selection.goal, allergies: selection.allergies, otherAllergies: selection.otherAllergies }), [selection.goal, selection.allergies, selection.otherAllergies]);
  const catalog = useMemo(() => buildMealCatalog(menuQuery.data || []), [menuQuery.data]);
  // Instant local swap preview for the customer's allergies (no prices, no costs).
  const resolutions = useMemo(() => {
    if (!answers.allergies.length) return null;
    const entries = plans.flatMap((plan) => {
      const summary = resolutionSummary(previewPlanSubstitution(plan, catalog, answers.allergies));
      return summary ? [[plan.id, summary]] : [];
    });
    return new Map(entries);
  }, [plans, catalog, answers.allergies]);
  const result = useMemo(() => recommendForAnswers(plans, answers, resolutions), [plans, answers, resolutions]);
  const planIds = useMemo(() => plans.map((plan) => plan.id), [plans]);
  const prices = useMealPlanQuotes(planIds, noAllergies);
  const showResult = currentView === "result";
  // The plan list stays hidden until the customer answers or skips the quiz.
  const showAllPlans = showResult || skipped;
  let announcement = "";
  if (showResult) {
    if (result.recommended) announcement = `We recommend ${result.recommended.name}. ${result.reason}.`;
    else if (needsDietitian(result)) announcement = "We can't make any plan safe for your allergies. Please call our dietitian before ordering.";
    else announcement = "No plan is available to order right now.";
  }

  /** Saves the quiz answers and shows the result, moving focus to its heading. */
  function completeQuiz(nextAnswers) {
    update(nextAnswers);
    setView("result");
    requestAnimationFrame(() => resultHeadingRef.current?.focus());
  }

  /** Reveals the plan list without answering, then scrolls and moves focus to it. */
  function skipQuiz() {
    setSkipped(true);
    requestAnimationFrame(() => {
      allPlansHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      allPlansHeadingRef.current?.focus({ preventScroll: true });
    });
  }

  return (
    <Container className="pb-section">
      <PageHeader eyebrow="Meal plans" title="Meal plans built around your goals." description="Answer two quick questions about your goal and any allergies, and we'll recommend the plan that suits you. You can still choose any plan." />
      {isPending && !plans.length ? <LoadingState className="mt-8" title="Loading meal plans" message="Checking our current plans and meals." /> : null}
      {!isPending && isError && !plans.length ? <ErrorState className="mt-8" title="We couldn't load our meal plans" message="Please check your connection and try again." action={<Button onClick={() => refetch()}>Try again</Button>} /> : null}
      {!isPending && !isError && !plans.length ? <EmptyState className="mt-8" title="Our meal plans are being prepared." message="Our goal-based meal plans will appear here soon. In the meantime, you can order individual prepared meals from the menu." action={<Button to={storefrontPaths.menu}>View the menu <ArrowRight className="size-4" aria-hidden="true" /></Button>} /> : null}
      {plans.length ? (
        <>
          <div className="mt-8">
            {showResult
              ? <PlanRecommendation result={result} answers={answers} headingRef={resultHeadingRef} onChangeAnswers={() => setView("quiz")} priceEntry={result.recommended ? prices.entry(result.recommended.id) : null} onRetryPrice={() => prices.refetch()} />
              : <PlanQuiz key={ready ? "saved-answers" : "initial-answers"} initialAnswers={answers} answered={ready && Boolean(selection.goal)} onComplete={completeQuiz} onSkip={skipQuiz} />}
          </div>
          <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
          {showAllPlans ? <section id="all-plans" className="mt-section-sm scroll-mt-24 border-t border-line pt-section-sm" aria-labelledby="all-plans-title">
            <h2 id="all-plans-title" ref={allPlansHeadingRef} tabIndex="-1" className="scroll-mt-24 font-display text-display-md text-brand-950 outline-none">All meal plans</h2>
            <p className="mt-6 max-w-2xl text-[0.9375rem] leading-editorial text-muted">{plansListIntro}</p>
            <ul className="mt-12 grid gap-x-10 gap-y-14 md:grid-cols-2 lg:grid-cols-3 xl:gap-x-12" aria-label="Nuede meal plans">
              {plans.map((plan) => (
                <li key={plan.id}>
                  <PlanCard plan={plan} priceEntry={prices.entry(plan.id)} onRetryPrice={() => prices.refetch()} resolution={showResult ? resolutions?.get(plan.id) ?? null : null} recommended={showResult && result.recommended?.id === plan.id} />
                </li>
              ))}
            </ul>
          </section> : null}
          <p className="mx-auto mt-16 max-w-3xl border-t border-line pt-8 text-center text-xs leading-6 text-muted">{nutritionDisclaimer}</p>
        </>
      ) : null}
    </Container>
  );
}
