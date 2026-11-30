import { zodResolver } from "@hookform/resolvers/zod";
import { variantFormSchema } from "@nuede/validation/catalog";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Button } from "../../../components/ui/Button.jsx";
import { Dialog } from "../../../components/ui/Dialog.jsx";
import { SelectInput, TextArea, TextInput } from "../../../components/ui/FormControls.jsx";
import { useToast } from "../../../components/ui/toastContext.js";
import { useAuth } from "../../auth/hooks/useAuth.js";
import { useMealCosts, useSaveMealCost } from "../hooks/useCatalog.js";
import { catalogErrorMessage, variantFormToRecord, variantToFormValues } from "../utils/catalogUtils.js";
import { canManageMealPlanPricing, costFieldAccess, costInputToKobo, costKoboToInput, indexMealCosts, mealCostErrorMessage, variantCostKobo } from "../utils/mealCostUtils.js";
import { AllergenFields } from "./AllergenFields.jsx";
import { CatalogImageField } from "./CatalogImageField.jsx";
import { CostPriceField } from "./CostPriceField.jsx";

/** Mounts a keyed variant editor so form state resets between variants. */
/** Mounts a keyed variant editor so form state resets between variants. */
export function VariantEditorDialog(props) {
  return props.open ? <VariantEditorDialogContent {...props} /> : null;
}

/** Coordinates grouped-variant validation, image changes, and persistence. */
/** Coordinates variant validation, image changes, persistence, and feedback. */
function VariantEditorDialogContent({ open, onClose, group, variant, mutation, onSaved }) {
  const nextSortOrder = Math.max(0, ...(group?.product_variants || []).map((item) => item.sort_order)) + 10;
  const auth = useAuth();
  const { notify } = useToast();
  const costsQuery = useMealCosts();
  const saveCostMutation = useSaveMealCost();
  const costIndex = useMemo(() => indexMealCosts(costsQuery.data), [costsQuery.data]);
  const initialCostKobo = variant ? variantCostKobo(costIndex, variant.id) : null;
  const costAccess = costFieldAccess({ canManage: canManageMealPlanPricing(auth.admin?.role), costsQuery });
  const { register, control, handleSubmit, setError, setValue, resetField, getFieldState, formState: { errors, isSubmitting } } = useForm({
    resolver: zodResolver(variantFormSchema),
    defaultValues: variantToFormValues(variant, nextSortOrder, initialCostKobo),
  });
  const allergens = useWatch({ control, name: "allergens" }) || [];
  const allergensConfirmed = useWatch({ control, name: "allergensConfirmed" }) === true;
  const priceNgn = useWatch({ control, name: "priceNgn" });
  const costNgn = useWatch({ control, name: "costNgn" });

  // Costs may finish loading after the dialog opens. Fill the field then,
  // unless the admin has already typed in it.
  useEffect(() => {
    if (!costsQuery.isSuccess || getFieldState("costNgn").isDirty) return;
    resetField("costNgn", { defaultValue: costKoboToInput(initialCostKobo) });
  }, [costsQuery.isSuccess, getFieldState, initialCostKobo, resetField]);
  const [imageFile, setImageFile] = useState(null);
  const [removeImage, setRemoveImage] = useState(false);

  const submit = handleSubmit(async (values) => {
    try {
      const saved = await mutation.mutateAsync({
        productId: group.id,
        id: variant?.id,
        record: variantFormToRecord(values),
        imageFile,
        removeImage,
        previousImagePath: variant?.image_path,
      });
      // Saved after the option (a new option needs its ID first), only when
      // changed and only by a role allowed to change costs.
      const costKobo = costInputToKobo(values.costNgn);
      if (costAccess === "edit" && costKobo !== initialCostKobo) {
        try {
          await saveCostMutation.mutateAsync({ variantId: saved.id, costKobo });
        } catch (costError) {
          notify(`${saved.name} was saved, but its cost price was not: ${mealCostErrorMessage(costError)}`, "error");
        }
      }
      onSaved(saved);
      onClose();
    } catch (error) {
      setError("root", { message: catalogErrorMessage(error) });
    }
  });

  const busy = isSubmitting || mutation.isPending || saveCostMutation.isPending;
  return <Dialog open={open} onClose={() => { if (!busy) onClose(); }} title={variant ? "Edit variant" : "Add variant"} description={`Variant data is independent within ${group?.name || "this grouped meal"}. Its stable ID never changes when edited or reordered.`} footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" form="variant-editor-form" busy={busy}>{variant ? "Save variant" : "Create variant"}</Button></>}><form id="variant-editor-form" className="grid gap-5" onSubmit={submit} noValidate><TextInput label="Variant name" required error={errors.name?.message} {...register("name")} /><TextArea label="Description" error={errors.description?.message} {...register("description")} /><section className="rounded-card border border-line p-4"><CatalogImageField label="Variant image" currentPath={variant?.image_path} file={imageFile} onFileChange={setImageFile} removeImage={removeImage} onRemoveImageChange={setRemoveImage} disabled={busy} /></section><div className="grid gap-4 sm:grid-cols-2"><TextInput label="Price (NGN)" inputMode="decimal" required error={errors.priceNgn?.message} {...register("priceNgn")} /><TextInput label="Sort position" inputMode="numeric" required help="Use reorder buttons after saving for accessible adjustments." error={errors.sortOrder?.message} {...register("sortOrder")} /><SelectInput label="Availability" error={errors.availability?.message} {...register("availability")}><option value="available">Available</option><option value="sold_out">Sold out</option><option value="unavailable">Unavailable</option></SelectInput><SelectInput label="Visibility" error={errors.visibility?.message} {...register("visibility")}><option value="shown">Shown</option><option value="hidden">Hidden</option></SelectInput></div><CostPriceField idPrefix="variant" priceNgn={priceNgn} costNgn={costNgn} access={costAccess} error={errors.costNgn?.message} inputProps={register("costNgn")} /><section className="grid gap-4 rounded-card border border-line bg-canvas p-4"><div><h3 className="font-semibold text-brand-950">Variant nutrition</h3><p className="mt-1 text-sm text-muted">These values apply only to this variant.</p></div><div className="grid gap-4 sm:grid-cols-2"><TextInput label="Calories" inputMode="numeric" error={errors.calories?.message} {...register("calories")} /><TextInput label="Protein (g)" inputMode="decimal" error={errors.protein?.message} {...register("protein")} /><TextInput label="Carbohydrates (g)" inputMode="decimal" error={errors.carbohydrates?.message} {...register("carbohydrates")} /><TextInput label="Fat (g)" inputMode="decimal" error={errors.fat?.message} {...register("fat")} /></div></section><AllergenFields idPrefix="variant" allergens={allergens} allergensConfirmed={allergensConfirmed} disabled={busy} onChange={(next) => { setValue("allergens", next.allergens, { shouldDirty: true, shouldValidate: true }); setValue("allergensConfirmed", next.allergensConfirmed, { shouldDirty: true }); }} />{errors.root?.message ? <p className="rounded-control bg-red-50 p-3 text-sm text-danger" role="alert">{errors.root.message}</p> : null}</form></Dialog>;
}
