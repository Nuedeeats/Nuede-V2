import { BEST_SELLER_LIMIT, normalizeBestSellerRanking } from "@nuede/domain/best-sellers";
import { supabase, supabaseConfigurationError } from "../../../lib/supabaseClient.js";
import { normalizeMenuProduct } from "../utils/menuModel.js";

export const catalogImageBucket = "product-images";

const publicProductStatuses = ["available", "sold_out", "price_pending", "unavailable"];
const menuProductFields = [
  "id", "category_id", "product_type", "name", "slug", "description", "price_kobo",
  "calories", "protein_g", "carbohydrates_g", "fat_g", "image_path", "status",
  "requires_variant_selection", "default_variant_id", "is_featured", "sort_order", "updated_at", "allergens", "allergens_confirmed", "meal_slots",
  "category:categories!inner(id,name,slug,is_enabled,sort_order)",
  "product_variants!product_variants_product_fk(id,product_id,name,description,price_kobo,calories,protein_g,carbohydrates_g,fat_g,image_path,status,sort_order,updated_at,allergens,allergens_confirmed)",
  "product_addon_assignments(addon_id,sort_order,addon:product_addons!product_addon_assignments_addon_fk(id,name,price_kobo,calories,protein_g,carbohydrates_g,fat_g,is_available,updated_at))",
].join(",");

/** Returns the configured Supabase client or fails with the setup error. */
function requireSupabase() {
  if (!supabase) throw new Error(supabaseConfigurationError);
  return supabase;
}

/** Converts a query failure into the storefront's stable menu error. */
function throwIfError(error) {
  if (error) throw new Error("The live menu could not be loaded.", { cause: error });
}

/** Resolves a public Storage object path to its customer-facing URL. */
export function getCatalogImageUrl(path) {
  if (!path) return "";
  return requireSupabase().storage.from(catalogImageBucket).getPublicUrl(path).data.publicUrl;
}

/** Loads enabled menu categories in their configured display order. */
export async function getCategories() {
  const { data, error } = await requireSupabase()
    .from("categories")
    .select("id,name,slug,sort_order")
    .eq("is_enabled", true)
    .order("sort_order")
    .order("name");
  throwIfError(error);
  return data || [];
}

/** Loads and normalizes every product visible to anonymous storefront users. */
export async function getMenuProducts() {
  // The enabled-category inner relationship and public RLS jointly define what
  // anonymous customers may see. Embedded variants/add-ons avoid N+1 requests.
  const { data, error } = await requireSupabase()
    .from("products")
    .select(menuProductFields)
    .in("status", publicProductStatuses)
    .order("sort_order")
    .order("name");
  throwIfError(error);
  return (data || []).map((row) => normalizeMenuProduct(row, getCatalogImageUrl));
}

/** Loads public historical slug mappings; RLS excludes redirects to private meals. */
export async function getProductSlugRedirects() {
  const { data, error } = await requireSupabase().from("product_slug_redirects").select("slug,product_id");
  throwIfError(error);
  return data || [];
}

/**
 * Loads the public best-seller ranking: menu-visible meal ids ranked by recent
 * sales. The database never returns quantities or revenue to guests.
 */
export async function getBestSellerRanking() {
  const { data, error } = await requireSupabase().rpc("get_storefront_best_sellers", { p_limit: BEST_SELLER_LIMIT });
  if (error) throw new Error("Best sellers could not be loaded.", { cause: error });
  return normalizeBestSellerRanking(data);
}
