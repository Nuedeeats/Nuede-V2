import { koboToNairaInput } from "@nuede/domain/currency";
import { groupedProductOrderabilityMessage } from "@nuede/domain/catalog";
import { optionalNumber, parseNairaToKobo, slugifyProductName } from "@nuede/validation/catalog";
import { ALLERGEN_KEYS, ALLERGENS } from "@nuede/validation/meal-plans";

import { canonicalMealSlotKeys, costKoboToInput, matchesDataGapFilter } from "./mealCostUtils.js";

const allergenLabels = new Map(ALLERGENS.map(({ key, label }) => [key, label]));

export const allergenFilterOptions = Object.freeze([
  { value: "all", label: "All allergen states" },
  { value: "unconfirmed", label: "Allergens not confirmed" },
  { value: "confirmed", label: "Allergens confirmed" },
]);

/** Returns unique known allergen keys in the shared display order. */
export function canonicalAllergenKeys(keys = []) {
  const present = new Set(keys);
  return ALLERGEN_KEYS.filter((key) => present.has(key));
}

/** Returns the allergen list with one key added or removed, in display order. */
export function toggleAllergen(allergens, key, checked) {
  const next = new Set(allergens);
  if (checked) next.add(key);
  else next.delete(key);
  return canonicalAllergenKeys([...next]);
}

/** Returns the customer-facing label for an allergen key (the key itself if unknown). */
export function allergenLabel(key) {
  return allergenLabels.get(key) || key;
}

/**
 * Returns whether a meal still needs its allergen information reviewed: the
 * meal itself, or any of its options, has not been ticked as confirmed.
 */
export function hasUnconfirmedAllergens(product) {
  if (!product) return false;
  if (product.allergens_confirmed !== true) return true;
  return (product.product_variants || []).some((variant) => variant.allergens_confirmed !== true);
}

/** Counts meals that still need allergen review, ignoring archived meals. */
export function countUnconfirmedAllergenMeals(products = []) {
  return products.filter((product) => product.status !== "archived" && hasUnconfirmedAllergens(product)).length;
}

export const catalogStatusOptions = Object.freeze([
  { value: "all", label: "All statuses" },
  { value: "available", label: "Available" },
  { value: "sold_out", label: "Sold out" },
  { value: "price_pending", label: "Price pending" },
  { value: "hidden", label: "Hidden" },
  { value: "archived", label: "Archived" },
  { value: "unavailable", label: "Unavailable" },
]);

/** Converts editable text to the lowercase hyphenated base used for catalog slugs. */
export function slugify(value) {
  return slugifyProductName(value) || "item";
}

/** Maps a standard-product form to database columns and exact integer-kobo values. */
export function productFormToRecord(values) {
  const status = values.visibility === "shown" ? values.availability : values.visibility;
  return {
    category_id: values.categoryId,
    product_type: "standard",
    name: values.name.trim(),
    slug: values.slug?.trim() || "",
    description: values.description.trim(),
    price_kobo: values.priceNgn === "" ? null : parseNairaToKobo(values.priceNgn),
    calories: optionalNumber(values.calories),
    protein_g: optionalNumber(values.protein),
    carbohydrates_g: optionalNumber(values.carbohydrates),
    fat_g: optionalNumber(values.fat),
    status,
    requires_variant_selection: false,
    default_variant_id: null,
    allergens: canonicalAllergenKeys(values.allergens),
    allergens_confirmed: values.allergensConfirmed === true,
    meal_slots: canonicalMealSlotKeys(values.mealSlots || []),
  };
}

/** Maps a grouped-product form to database columns and variant-selection rules. */
export function groupedProductFormToRecord(values) {
  return {
    category_id: values.categoryId,
    product_type: "grouped",
    name: values.name.trim(),
    slug: values.slug?.trim() || "",
    description: values.description.trim(),
    price_kobo: null,
    calories: null,
    protein_g: null,
    carbohydrates_g: null,
    fat_g: null,
    status: values.visibility === "shown" ? values.availability : values.visibility,
    requires_variant_selection: values.selectionMode === "required",
    default_variant_id: values.selectionMode === "automatic" ? values.defaultVariantId : null,
    allergens: canonicalAllergenKeys(values.allergens),
    allergens_confirmed: values.allergensConfirmed === true,
    meal_slots: canonicalMealSlotKeys(values.mealSlots || []),
  };
}

/** Maps a standard product row into stable editor defaults. */
export function productToFormValues(product, defaultCategoryId = "", costKobo = null) {
  const visibility = ["hidden", "archived"].includes(product?.status) ? product.status : "shown";
  const availability = visibility === "shown"
    ? product?.status || "available"
    : product?.price_kobo === null || product?.price_kobo === undefined
      ? "price_pending"
      : "available";

  return {
    name: product?.name || "",
    slug: product?.slug || "",
    categoryId: product?.category_id || defaultCategoryId,
    description: product?.description || "",
    priceNgn: koboToNairaInput(product?.price_kobo),
    calories: product?.calories?.toString() || "",
    protein: product?.protein_g?.toString() || "",
    carbohydrates: product?.carbohydrates_g?.toString() || "",
    fat: product?.fat_g?.toString() || "",
    availability,
    visibility,
    addonIds: product?.product_addon_assignments?.map((assignment) => assignment.addon_id) || [],
    allergens: canonicalAllergenKeys(product?.allergens || []),
    allergensConfirmed: product?.allergens_confirmed === true,
    mealSlots: canonicalMealSlotKeys(product?.meal_slots || []),
    costNgn: costKoboToInput(costKobo),
  };
}

/** Maps a grouped product row into editor defaults, including selection mode. */
export function groupedProductToFormValues(product, defaultCategoryId = "") {
  const visibility = ["hidden", "archived"].includes(product?.status) ? product.status : "shown";
  const availability = visibility === "shown" ? product?.status || "unavailable" : "unavailable";
  return {
    name: product?.name || "",
    slug: product?.slug || "",
    categoryId: product?.category_id || defaultCategoryId,
    description: product?.description || "",
    availability: ["available", "sold_out", "unavailable"].includes(availability) ? availability : "unavailable",
    visibility,
    selectionMode: product?.requires_variant_selection === false ? "automatic" : "required",
    defaultVariantId: product?.default_variant_id || "",
    addonIds: product?.product_addon_assignments?.map((assignment) => assignment.addon_id) || [],
    allergens: canonicalAllergenKeys(product?.allergens || []),
    allergensConfirmed: product?.allergens_confirmed === true,
    mealSlots: canonicalMealSlotKeys(product?.meal_slots || []),
  };
}

/** Maps a variant form to database columns and exact integer-kobo values. */
export function variantFormToRecord(values) {
  return {
    name: values.name.trim(),
    description: values.description.trim(),
    price_kobo: values.priceNgn === "" ? null : parseNairaToKobo(values.priceNgn),
    calories: optionalNumber(values.calories),
    protein_g: optionalNumber(values.protein),
    carbohydrates_g: optionalNumber(values.carbohydrates),
    fat_g: optionalNumber(values.fat),
    status: values.visibility === "shown" ? values.availability : "hidden",
    sort_order: Number(values.sortOrder),
    allergens: canonicalAllergenKeys(values.allergens),
    allergens_confirmed: values.allergensConfirmed === true,
  };
}

/** Maps an optional variant row into editor defaults for create or update. */
export function variantToFormValues(variant, nextSortOrder = 10, costKobo = null) {
  const visibility = variant?.status === "hidden" ? "hidden" : "shown";
  return {
    name: variant?.name || "",
    description: variant?.description || "",
    priceNgn: koboToNairaInput(variant?.price_kobo),
    calories: variant?.calories?.toString() || "",
    protein: variant?.protein_g?.toString() || "",
    carbohydrates: variant?.carbohydrates_g?.toString() || "",
    fat: variant?.fat_g?.toString() || "",
    availability: visibility === "shown" ? variant?.status || "unavailable" : "unavailable",
    visibility,
    sortOrder: String(variant?.sort_order ?? nextSortOrder),
    allergens: canonicalAllergenKeys(variant?.allergens || []),
    allergensConfirmed: variant?.allergens_confirmed === true,
    costNgn: costKoboToInput(costKobo),
  };
}

/** Maps an add-on form to database columns and exact integer-kobo values. */
export function addonFormToRecord(values) {
  return {
    name: values.name.trim(),
    price_kobo: parseNairaToKobo(values.priceNgn),
    calories: optionalNumber(values.calories),
    protein_g: optionalNumber(values.protein),
    carbohydrates_g: optionalNumber(values.carbohydrates),
    fat_g: optionalNumber(values.fat),
    is_available: values.isAvailable,
  };
}

/** Maps an optional add-on row into editor defaults for create or update. */
export function addonToFormValues(addon) {
  return {
    name: addon?.name || "",
    priceNgn: koboToNairaInput(addon?.price_kobo),
    calories: addon?.calories?.toString() || "",
    protein: addon?.protein_g?.toString() || "",
    carbohydrates: addon?.carbohydrates_g?.toString() || "",
    fat: addon?.fat_g?.toString() || "",
    isAvailable: addon?.is_available ?? true,
  };
}

/**
 * Applies admin catalog search, category, status, product-type, allergen and
 * data-gap filters. `costIndex` comes from `indexMealCosts`; when it is null
 * (costs not loaded) the "No cost price" filter matches nothing.
 */
export function filterProducts(products, { search = "", category = "all", status = "all", type = "all", allergens = "all", gaps = "all" }, { costIndex = null } = {}) {
  const normalizedSearch = search.trim().toLocaleLowerCase();
  return products.filter((product) => {
    const matchesSearch = normalizedSearch === ""
      || product.name.toLocaleLowerCase().includes(normalizedSearch);
    const matchesCategory = category === "all" || product.category_id === category;
    const matchesStatus = status === "all" || product.status === status;
    const matchesType = type === "all" || product.product_type === type;
    const matchesAllergens = allergens === "all"
      || (allergens === "unconfirmed") === hasUnconfirmedAllergens(product);
    return matchesSearch && matchesCategory && matchesStatus && matchesType && matchesAllergens
      && matchesDataGapFilter(product, gaps, costIndex);
  });
}

/** Resolves a requested admin action to the next permitted product status. */
export function nextProductStatus(product, action) {
  if (action === "mark_available") {
    if (product.product_type === "grouped") {
      const validationMessage = groupedProductOrderabilityMessage(
        { ...product, status: "available" },
        product.product_variants,
      );
      if (validationMessage) throw new Error(validationMessage);
    } else if (product.price_kobo === null || product.price_kobo === undefined) {
      throw new Error("Add a price before marking this product available.");
    }
    return "available";
  }
  if (action === "mark_sold_out") {
    if (product.product_type === "standard" && (product.price_kobo === null || product.price_kobo === undefined)) {
      throw new Error("Add a price before marking this product sold out.");
    }
    return "sold_out";
  }
  if (action === "hide") return "hidden";
  if (action === "show") {
    if (product.product_type === "grouped") {
      const candidate = { ...product, status: "available" };
      return groupedProductOrderabilityMessage(candidate, product.product_variants) ? "unavailable" : "available";
    }
    return product.price_kobo === null || product.price_kobo === undefined ? "price_pending" : "available";
  }
  if (action === "archive") return "archived";
  if (action === "restore") return "hidden";
  throw new Error("Choose a valid status action.");
}

/** Returns whether a delete failed because a meal-plan schedule still uses the meal or option. */
function isMealPlanReferenceError(error) {
  if (error?.code === "23001") return true;
  return error?.code === "23503" && /meal_plan_items/.test([error.message, error.details, error.hint].filter(Boolean).join(" "));
}

/** Translates database/catalog failures into actionable admin-facing copy. */
export function catalogErrorMessage(error) {
  if (error?.code === "23505") return "That name is already in use. Choose a different name.";
  // Plan items reference meals ON DELETE RESTRICT, which PostgreSQL reports as
  // restrict_violation (23001); match 23503 too if the reference is named.
  if (isMealPlanReferenceError(error)) return "This meal is used in a meal plan. Remove it from the plan first.";
  if (error?.code === "23503") return "This change is blocked because related catalog records still reference it.";
  if (error?.code === "23514") return error.message || "The catalog change conflicts with a database rule. Review the entered values.";
  if (["42501", "PGRST301"].includes(error?.code)) return "Your session is not authorized to make this catalog change.";
  return error?.message || "The catalog operation could not be completed.";
}
