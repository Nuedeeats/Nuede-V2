import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { AdminPageHeader } from "../components/layout/AdminPageHeader.jsx";
import { Button } from "../components/ui/Button.jsx";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/FeedbackStates.jsx";
import { useToast } from "../components/ui/toastContext.js";
import { useMealCosts, useProducts } from "../features/catalog/hooks/useCatalog.js";
import { useMealPlanPricingSettings } from "../features/meal-plan-pricing/hooks/useMealPlanPricingAdmin.js";
import { AllergenCoverageMatrix } from "../features/meal-plans/components/AllergenCoverageMatrix.jsx";
import { MealPlanAllergyCheckDialog } from "../features/meal-plans/components/MealPlanAllergyCheckDialog.jsx";
import { MealPlanCard } from "../features/meal-plans/components/MealPlanCard.jsx";
import { MealPlanDetailsDialog } from "../features/meal-plans/components/MealPlanDetailsDialog.jsx";
import { MealPlanScheduleDialog } from "../features/meal-plans/components/MealPlanScheduleDialog.jsx";
import { RecommendationPreview } from "../features/meal-plans/components/RecommendationPreview.jsx";
import { useMealPlans, useSaveMealPlanSchedule, useUpdateMealPlanDetails, useUpdateMealPlanStatus } from "../features/meal-plans/hooks/useMealPlans.js";
import {
  allergenCoverageMatrix,
  buildCatalogLookup,
  getPublishReadiness,
  mealCostMap,
  mealPlanErrorMessage,
  normalizePlan,
  planAllergens,
  planNutrition,
  planPricingPreview,
  pricingAttentionSummary,
  pricingSettingsFromRow,
  publishedPlanWarnings,
  toAdminMealCatalog,
} from "../features/meal-plans/utils/mealPlanAdminModel.js";

const emptyRecords = Object.freeze([]);
const statusMessages = { available: "is published", sold_out: "is marked sold out", hidden: "is hidden" };

/** Renders the "N of M plans need attention" line at the top of the page. */
function PricingAttentionBanner({ summary, loading }) {
  if (loading) return <p className="rounded-control border border-line bg-canvas p-3 text-sm text-muted" role="status">Calculating plan prices…</p>;
  const warning = summary.tone === "warning";
  const Icon = warning ? AlertTriangle : CheckCircle2;
  return <p className={`flex items-center gap-2 rounded-control border p-3 text-sm font-semibold ${warning ? "border-warning/40 bg-amber-50 text-warning" : summary.tone === "success" ? "border-line bg-brand-100 text-success" : "border-line bg-canvas text-muted"}`} role="status"><Icon className="size-4 shrink-0" aria-hidden="true" />{summary.message}</p>;
}

/**
 * Coordinates the five fixed meal plans: loads plans, the admin catalog, cost
 * prices and pricing settings once, derives each plan's readiness, allergens,
 * nutrition and calculated price (with the shared Cycle 8 engines, locally),
 * and owns the details, schedule, allergy-check and status actions plus the
 * allergen coverage table and the recommendation preview.
 */
export function MealPlansPage() {
  const plansQuery = useMealPlans();
  const productsQuery = useProducts();
  const costsQuery = useMealCosts();
  const pricingQuery = useMealPlanPricingSettings();
  const detailsMutation = useUpdateMealPlanDetails();
  const scheduleMutation = useSaveMealPlanSchedule();
  const statusMutation = useUpdateMealPlanStatus();
  const mutateStatus = statusMutation.mutateAsync;
  const { notify } = useToast();
  const [detailsPlanId, setDetailsPlanId] = useState(null);
  const [schedulePlanId, setSchedulePlanId] = useState(null);
  const [allergyCheck, setAllergyCheck] = useState(null);
  const [statusPendingId, setStatusPendingId] = useState(null);

  const rows = plansQuery.data || emptyRecords;
  const products = productsQuery.data || emptyRecords;
  const catalog = useMemo(() => buildCatalogLookup(products, rows), [products, rows]);
  const plans = useMemo(() => rows.map(normalizePlan), [rows]);
  // Costs or settings that fail to load make the preview partial, never wrong:
  // no costs means no margin check (said on every card), no settings means no price.
  const pricingLoading = costsQuery.isPending || pricingQuery.isPending;
  const pricingContext = useMemo(() => ({
    lookup: catalog,
    catalog: toAdminMealCatalog(catalog),
    costs: costsQuery.isSuccess ? mealCostMap(costsQuery.data) : null,
    settings: pricingQuery.isSuccess ? pricingSettingsFromRow(pricingQuery.data) : null,
  }), [catalog, costsQuery.isSuccess, costsQuery.data, pricingQuery.isSuccess, pricingQuery.data]);
  const summaries = useMemo(() => new Map(plans.map((plan) => [plan.id, {
    readiness: getPublishReadiness(plan, catalog),
    warnings: publishedPlanWarnings(plan, catalog),
    allergens: planAllergens(plan, catalog),
    nutrition: planNutrition(plan, catalog),
    pricing: planPricingPreview(plan, pricingContext),
  }])), [catalog, plans, pricingContext]);
  const attention = useMemo(() => pricingAttentionSummary([...summaries.values()].map(({ pricing }) => pricing)), [summaries]);
  const coverage = useMemo(() => allergenCoverageMatrix(plans, pricingContext), [plans, pricingContext]);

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
    <AdminPageHeader eyebrow="Fixed meal plans" title="Meal Plans" description="Set each plan's length, meal slots, goals, image and fixed meals, then publish it. Each plan's price is calculated from its meals and your meal plan pricing settings; allergens are worked out from the meals." />
    <div className="mt-6">
      {loading ? <LoadingState title="Loading meal plans" message="Fetching the plans, their meals and the menu." />
        : queryError ? <ErrorState title="Unable to load meal plans" message={mealPlanErrorMessage(queryError)} action={<Button variant="secondary" onClick={retry}>Try again</Button>} />
          : plans.length === 0 ? <EmptyState title="No meal plans found" message="The five fixed plans are created by the database migration. Apply it, then reload this page." />
            : <div className="grid gap-6">
              <PricingAttentionBanner summary={attention} loading={pricingLoading} />
              <div className="grid gap-5 xl:grid-cols-2">{plans.map((plan) => <MealPlanCard key={plan.id} plan={plan} summary={summaries.get(plan.id)} pending={statusPendingId === plan.id} pricingLoading={pricingLoading} onEditDetails={(target) => setDetailsPlanId(target.id)} onEditMeals={(target) => setSchedulePlanId(target.id)} onAllergyCheck={(target) => setAllergyCheck({ planId: target.id, allergies: [] })} onStatusChange={changeStatus} />)}</div>
              <AllergenCoverageMatrix matrix={coverage} onOpenCell={(planId, allergen) => setAllergyCheck({ planId, allergies: [allergen] })} />
              <RecommendationPreview plans={plans} catalog={catalog} />
            </div>}
    </div>
    <MealPlanDetailsDialog open={Boolean(detailsPlanId)} onClose={() => setDetailsPlanId(null)} plan={rows.find((row) => row.id === detailsPlanId)} mutation={detailsMutation} onSaved={(saved) => notify(`${saved.name} details were saved.`)} />
    <MealPlanScheduleDialog open={Boolean(schedulePlanId)} onClose={() => setSchedulePlanId(null)} plan={plans.find((plan) => plan.id === schedulePlanId)} products={products} catalog={catalog} mutation={scheduleMutation} onSaved={(saved) => notify(`${saved.name} meals were saved.`)} />
    <MealPlanAllergyCheckDialog key={allergyCheck ? `${allergyCheck.planId}:${allergyCheck.allergies.join(",")}` : "closed"} open={Boolean(allergyCheck)} onClose={() => setAllergyCheck(null)} plan={plans.find((plan) => plan.id === allergyCheck?.planId)} context={pricingContext} initialAllergies={allergyCheck?.allergies || emptyRecords} />
  </>;
}
