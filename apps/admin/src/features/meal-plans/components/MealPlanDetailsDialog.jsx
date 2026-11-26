import { zodResolver } from "@hookform/resolvers/zod";
import { GOALS, mealPlanAdminFormSchema } from "@nuede/validation/meal-plans";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Button } from "../../../components/ui/Button.jsx";
import { Dialog } from "../../../components/ui/Dialog.jsx";
import { CheckboxField, TextArea, TextInput } from "../../../components/ui/FormControls.jsx";
import { CatalogImageField } from "../../catalog/components/CatalogImageField.jsx";
import { detailsFormToRecord, mealPlanErrorMessage, planToDetailsFormValues } from "../utils/mealPlanAdminModel.js";

/** Mounts the details editor only while open so each plan starts from fresh values. */
export function MealPlanDetailsDialog(props) {
  return props.open && props.plan ? <MealPlanDetailsDialogContent {...props} /> : null;
}

/**
 * Edits a plan's name, tagline, description, image, price and goals with the
 * shared admin form schema. The slug is shown read-only; length, slots and
 * status are carried through validation unchanged and are never written here.
 */
function MealPlanDetailsDialogContent({ open, onClose, plan, mutation, onSaved }) {
  const { register, control, handleSubmit, setValue, setError, formState: { errors, isSubmitting } } = useForm({
    resolver: zodResolver(mealPlanAdminFormSchema),
    defaultValues: planToDetailsFormValues(plan),
  });
  const goalKeys = useWatch({ control, name: "goalKeys" }) || [];
  const [imageFile, setImageFile] = useState(null);
  const [removeImage, setRemoveImage] = useState(false);
  const busy = isSubmitting || mutation.isPending;

  const submit = handleSubmit(async (values) => {
    try {
      const saved = await mutation.mutateAsync({
        id: plan.id,
        record: detailsFormToRecord(values),
        imageFile,
        removeImage,
        previousImagePath: plan.image_path,
      });
      onSaved(saved);
      onClose();
    } catch (error) {
      setError("root", { message: mealPlanErrorMessage(error) });
    }
  });

  const toggleGoal = (key, checked) => {
    const next = checked ? [...new Set([...goalKeys, key])] : goalKeys.filter((goal) => goal !== key);
    setValue("goalKeys", GOALS.map((goal) => goal.key).filter((goal) => next.includes(goal)), { shouldDirty: true, shouldValidate: true });
  };

  return <Dialog open={open} onClose={() => { if (!busy) onClose(); }} title={`Edit ${plan.name} details`} description="The price is the fixed amount customers pay for the whole plan, independent of the meal prices. Length and meal slots are set in Edit meals." footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" form="meal-plan-details-form" busy={busy}>Save details</Button></>}>
    <form id="meal-plan-details-form" className="grid gap-5" onSubmit={submit} noValidate>
      <div className="grid gap-5 sm:grid-cols-2">
        <TextInput label="Plan name" required autoComplete="off" error={errors.name?.message} {...register("name")} />
        <TextInput label="URL slug" readOnly help="Fixed so links to this plan keep working." error={errors.slug?.message} {...register("slug")} />
      </div>
      <TextInput label="Tagline" help="One short line shown on the plan card. 120 characters or fewer." error={errors.tagline?.message} {...register("tagline")} />
      <TextArea label="Description" help="1,000 characters or fewer." error={errors.description?.message} {...register("description")} />
      <section className="rounded-card border border-line p-4"><CatalogImageField label="Plan image" currentPath={plan.image_path} file={imageFile} onFileChange={setImageFile} removeImage={removeImage} onRemoveImageChange={setRemoveImage} disabled={busy} /></section>
      <TextInput label="Plan price (NGN)" inputMode="decimal" placeholder="45000" help={plan.status === "hidden" ? "Required before publishing. Stored as integer kobo." : "Customers can see this plan, so it must keep a price."} error={errors.priceNgn?.message} {...register("priceNgn")} />
      <fieldset className="grid gap-2 rounded-card border border-line p-4" disabled={busy}>
        <legend className="px-1 font-semibold text-brand-950">Goals this plan suits</legend>
        <p className="text-sm text-muted">The quiz recommends this plan to customers who pick one of these goals.</p>
        {GOALS.map(({ key, label }) => <div key={key} className="flex min-h-11 items-center"><CheckboxField id={`meal-plan-goal-${key}`} label={label} checked={goalKeys.includes(key)} onChange={(event) => toggleGoal(key, event.target.checked)} /></div>)}
        {errors.goalKeys?.message ? <p className="text-sm text-danger">{errors.goalKeys.message}</p> : null}
      </fieldset>
      {errors.root?.message ? <p className="rounded-control bg-red-50 p-3 text-sm text-danger" role="alert">{errors.root.message}</p> : null}
    </form>
  </Dialog>;
}
