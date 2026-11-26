import { useCallback, useMemo, useState } from "react";

import { AdminPageHeader } from "../components/layout/AdminPageHeader.jsx";
import { Button } from "../components/ui/Button.jsx";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/FeedbackStates.jsx";
import { useToast } from "../components/ui/toastContext.js";
import { useProducts } from "../features/catalog/hooks/useCatalog.js";
import { MealPlanCard } from "../features/meal-plans/components/MealPlanCard.jsx";
import { MealPlanDetailsDialog } from "../features/meal-plans/components/MealPlanDetailsDialog.jsx";
import { MealPlanScheduleDialog } from "../features/meal-plans/components/MealPlanScheduleDialog.jsx";
import { RecommendationPreview } from "../features/meal-plans/components/RecommendationPreview.jsx";
import { useMealPlans, useSaveMealPlanSchedule, useUpdateMealPlanDetails, useUpdateMealPlanStatus } from "../features/meal-plans/hooks/useMealPlans.js";
import {
  buildCatalogLookup,
  getPublishReadiness,
  mealPlanErrorMessage,
  normalizePlan,
  planAllergens,
  planNutrition,
  publishedPlanWarnings,
} from "../features/meal-plans/utils/mealPlanAdminModel.js";

const emptyRecords = Object.freeze([]);
const statusMessages = { available: "is published", sold_out: "is marked sold out", hidden: "is hidden" };

/**
 * Coordinates the five fixed meal plans: loads plans and the admin catalog,
 * derives each plan's readiness, allergens and nutrition, and owns the
 * details, schedule and status actions plus the recommendation preview.
 */
export function MealPlansPage() {
  const plansQuery = useMealPlans();
  const productsQuery = useProducts();
  const detailsMutation = useUpdateMealPlanDetails();
  const scheduleMutation = useSaveMealPlanSchedule();
  const statusMutation = useUpdateMealPlanStatus();
  const mutateStatus = statusMutation.mutateAsync;
  const { notify } = useToast();
  const [detailsPlanId, setDetailsPlanId] = useState(null);
  const [schedulePlanId, setSchedulePlanId] = useState(null);
  const [statusPendingId, setStatusPendingId] = useState(null);

  const rows = plansQuery.data || emptyRecords;
  const products = productsQuery.data || emptyRecords;
  const catalog = useMemo(() => buildCatalogLookup(products, rows), [products, rows]);
  const plans = useMemo(() => rows.map(normalizePlan), [rows]);
  const summaries = useMemo(() => new Map(plans.map((plan) => [plan.id, {
    readiness: getPublishReadiness(plan, catalog),
    warnings: publishedPlanWarnings(plan, catalog),
    allergens: planAllergens(plan, catalog),
    nutrition: planNutrition(plan, catalog),
  }])), [catalog, plans]);

  const changeStatus = useCallback(async (plan, action) => {
    setStatusPendingId(plan.id);
    try {
      await mutateStatus({ id: plan.id, status: action.status });
      notify(`${plan.name} ${statusMessages[action.status]}.`);
    } catch (error) {
      notify(mealPlanErrorMessage(error), "error");
    } finally {
      setStatusPendingId(null);
    }
  }, [mutateStatus, notify]);

  const loading = plansQuery.isPending || productsQuery.isPending;
  const queryError = plansQuery.error || productsQuery.error;
  const retry = () => Promise.all([plansQuery.refetch(), productsQuery.refetch()]);

  return <>
    <AdminPageHeader eyebrow="Fixed meal plans" title="Meal Plans" description="Set each plan's price, length, meal slots, goals, image and fixed meals, then publish it. Allergens are worked out from the meals. Customers see “Coming soon” until the meal-plan pages launch." />
    <div className="mt-6">
      {loading ? <LoadingState title="Loading meal plans" message="Fetching the plans, their meals and the menu." />
        : queryError ? <ErrorState title="Unable to load meal plans" message={mealPlanErrorMessage(queryError)} action={<Button variant="secondary" onClick={retry}>Try again</Button>} />
          : plans.length === 0 ? <EmptyState title="No meal plans found" message="The five fixed plans are created by the database migration. Apply it, then reload this page." />
            : <div className="grid gap-6">
              <div className="grid gap-5 xl:grid-cols-2">{plans.map((plan) => <MealPlanCard key={plan.id} plan={plan} summary={summaries.get(plan.id)} pending={statusPendingId === plan.id} onEditDetails={(target) => setDetailsPlanId(target.id)} onEditMeals={(target) => setSchedulePlanId(target.id)} onStatusChange={changeStatus} />)}</div>
              <RecommendationPreview plans={plans} catalog={catalog} />
            </div>}
    </div>
    <MealPlanDetailsDialog open={Boolean(detailsPlanId)} onClose={() => setDetailsPlanId(null)} plan={rows.find((row) => row.id === detailsPlanId)} mutation={detailsMutation} onSaved={(saved) => notify(`${saved.name} details were saved.`)} />
    <MealPlanScheduleDialog open={Boolean(schedulePlanId)} onClose={() => setSchedulePlanId(null)} plan={plans.find((plan) => plan.id === schedulePlanId)} products={products} catalog={catalog} mutation={scheduleMutation} onSaved={(saved) => notify(`${saved.name} meals were saved.`)} />
  </>;
}
