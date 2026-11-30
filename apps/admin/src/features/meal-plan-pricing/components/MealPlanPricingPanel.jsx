import { zodResolver } from "@hookform/resolvers/zod";
import { formatKobo } from "@nuede/domain/currency";
import { mealPlanPricingFormSchema } from "@nuede/validation/meal-plan-pricing";
import { BadgePercent } from "lucide-react";
import { useEffect } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Panel } from "../../../components/ui/AdminPrimitives.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { ErrorState, LoadingState } from "../../../components/ui/FeedbackStates.jsx";
import { TextInput } from "../../../components/ui/FormControls.jsx";
import { useToast } from "../../../components/ui/toastContext.js";
import { useAuth } from "../../auth/hooks/useAuth.js";
import { canManageMealPlanPricing } from "../../catalog/utils/mealCostUtils.js";
import { useMealPlanPricingSettings, useUpdateMealPlanPricingSettings } from "../hooks/useMealPlanPricingAdmin.js";
import {
  isPricingPermissionError,
  mealPlanPricingErrorMessage,
  mealPlanPricingExample,
  mealPlanPricingFormToRecord,
  mealPlanPricingToFormValues,
} from "../utils/mealPlanPricingUtils.js";

const emptyValues = Object.freeze({ discountPercent: "0", minMarginPercent: "0", minPricePerMealNgn: "" });

/** Live "₦50,000 of meals → customer pays ₦45,000" example for the current values. */
function PricingExample({ values }) {
  const example = mealPlanPricingExample(values);
  if (!example) return <p className="text-sm text-muted">Enter valid values to see an example.</p>;
  return <div className="rounded-control border border-line bg-canvas p-4 text-sm" aria-live="polite">
    <p className="font-semibold text-brand-950">Example: {formatKobo(example.mealsTotalKobo)} of meals → customer pays {formatKobo(example.subtotalKobo)}{example.discountKobo ? ` (${formatKobo(example.discountKobo)} off)` : " (no discount)"}</p>
    <p className="mt-1 text-muted">Prices are rounded up to the nearest whole naira.{example.marginRuleOn ? " If a plan's meals cost too much to keep the minimum margin, that plan gets a smaller discount." : ""}{example.minPricePerMealKobo !== null ? ` A plan never costs less than ${formatKobo(example.minPricePerMealKobo)} per meal.` : ""}</p>
  </div>;
}

/**
 * Settings panel for the meal-plan discount, minimum margin and minimum price
 * per meal. Follows the checkout-settings pattern: load, validate with the
 * shared schema, save without optimistic updates, toast on success or error.
 */
export function MealPlanPricingPanel() {
  const auth = useAuth();
  const canManage = canManageMealPlanPricing(auth.admin?.role);
  const { notify } = useToast();
  const query = useMealPlanPricingSettings();
  const mutation = useUpdateMealPlanPricingSettings();
  const { register, handleSubmit, reset, control, formState: { errors, isDirty } } = useForm({
    resolver: zodResolver(mealPlanPricingFormSchema),
    defaultValues: emptyValues,
  });
  const values = useWatch({ control });

  useEffect(() => {
    if (query.data) reset(mealPlanPricingToFormValues(query.data));
  }, [query.data, reset]);

  /** Validates and saves the pricing rules; the form only resets to what the server returns. */
  function save(formValues) {
    if (!canManage) return;
    mutation.mutate(mealPlanPricingFormToRecord(formValues), {
      onSuccess: (saved) => {
        reset(mealPlanPricingToFormValues(saved));
        notify("Meal plan pricing updated.", "success");
      },
      onError: (error) => notify(mealPlanPricingErrorMessage(error), "error"),
    });
  }

  const disabled = !canManage || mutation.isPending;

  return <section className="mt-6" aria-labelledby="meal-plan-pricing-heading">
    {query.isPending ? <LoadingState title="Loading meal plan pricing" message="Reading the current discount and margin rules." /> : null}
    {query.isError ? <ErrorState title="Meal plan pricing is unavailable" message={isPricingPermissionError(query.error) ? "Your account can't view meal plan pricing. Ask an owner or administrator." : "No defaults are assumed and no changes were made."} action={isPricingPermissionError(query.error) ? null : <Button onClick={() => query.refetch()}>Try again</Button>} /> : null}
    {query.isSuccess ? <Panel className="p-5 sm:p-7">
      <div className="flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700"><BadgePercent className="size-5" aria-hidden="true" /></div>
        <div>
          <h2 id="meal-plan-pricing-heading" className="text-xl font-semibold text-brand-950">Meal plan pricing</h2>
          <ul className="mt-2 grid list-disc gap-1 pl-5 text-sm leading-6 text-muted">
            <li>Plan price = sum of the plan&apos;s meal prices minus this discount.</li>
            <li>If the discount would push a plan below the minimum margin, the discount is automatically reduced for that plan.</li>
            <li>The margin check needs a cost price for every meal in the plan. Plans with missing costs get no discount.</li>
          </ul>
          <p className="mt-2 text-sm text-muted">These rules are saved now and take effect for customers when calculated plan prices go live.</p>
        </div>
      </div>
      {!canManage ? <p className="mt-4 text-sm text-muted" role="status">Only owners and administrators can change meal plan pricing.</p> : null}
      <form className="mt-6 grid gap-5" noValidate onSubmit={handleSubmit(save)}>
        <div className="grid gap-5 sm:grid-cols-3">
          <TextInput label="Meal plan discount (%)" inputMode="decimal" placeholder="10" help="0–50, up to two decimals." error={errors.discountPercent?.message} disabled={disabled} {...register("discountPercent")} />
          <TextInput label="Minimum profit margin (%)" inputMode="decimal" placeholder="20" help="0–90, up to two decimals. 0 means off." error={errors.minMarginPercent?.message} disabled={disabled} {...register("minMarginPercent")} />
          <TextInput label="Minimum price per meal (NGN)" inputMode="decimal" placeholder="3000" help="Optional. Leave empty to turn it off." error={errors.minPricePerMealNgn?.message} disabled={disabled} {...register("minPricePerMealNgn")} />
        </div>
        <PricingExample values={values} />
        <Button type="submit" busy={mutation.isPending} disabled={disabled || !isDirty}>Save meal plan pricing</Button>
      </form>
    </Panel> : null}
  </section>;
}
