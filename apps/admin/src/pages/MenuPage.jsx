import { FolderCog, Layers3, Plus, Puzzle } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { AdminPageHeader } from "../components/layout/AdminPageHeader.jsx";
import { MetricCard, Panel } from "../components/ui/AdminPrimitives.jsx";
import { Button } from "../components/ui/Button.jsx";
import { Dialog } from "../components/ui/Dialog.jsx";
import { EmptyState, ErrorState, LoadingState } from "../components/ui/FeedbackStates.jsx";
import { useToast } from "../components/ui/toastContext.js";
import { AddonManagerDialog } from "../features/catalog/components/AddonManagerDialog.jsx";
import { BestSellersPanel } from "../features/catalog/components/BestSellersPanel.jsx";
import { CategoryManagerDialog } from "../features/catalog/components/CategoryManagerDialog.jsx";
import { GroupedProductEditorDialog } from "../features/catalog/components/GroupedProductEditorDialog.jsx";
import { ProductEditorDialog } from "../features/catalog/components/ProductEditorDialog.jsx";
import { ProductFilters } from "../features/catalog/components/ProductFilters.jsx";
import { ProductList } from "../features/catalog/components/ProductList.jsx";
import {
  useAddons,
  useBestSellerRanking,
  useCategories,
  useClearBestSellerPicks,
  useCreateProduct,
  useDeleteProduct,
  useMealCosts,
  useProducts,
  useSetProductBestSeller,
  useUpdateProduct,
  useUpdateProductStatus,
} from "../features/catalog/hooks/useCatalog.js";
import { previewBestSellers } from "../features/catalog/utils/bestSellerUtils.js";
import { catalogErrorMessage, countUnconfirmedAllergenMeals, filterProducts, nextProductStatus } from "../features/catalog/utils/catalogUtils.js";
import { countCostGaps, countSlotGaps, indexMealCosts, MEAL_SLOT_GAP_FILTERS, mealCountPhrase } from "../features/catalog/utils/mealCostUtils.js";

const initialFilters = { search: "", category: "all", status: "all", type: "all", allergens: "all", gaps: "all" };
const linkableGapFilters = new Set(Object.values(MEAL_SLOT_GAP_FILTERS));

/**
 * Returns the starting filters. A link such as `/menu?gaps=no_cost` (used by
 * the Meal Plans pricing warnings) opens the matching data-gap filter.
 */
function filtersFromLink(params) {
  const gaps = params.get("gaps");
  return linkableGapFilters.has(gaps) ? { ...initialFilters, gaps } : initialFilters;
}

/**
 * Meal Plan v2 data-entry progress: available meals without a cost price or
 * without swap slots, each with a shortcut to the matching filter.
 */
function MealPlanDataGaps({ costGapCount, slotGapCount, costsQuery, onShow }) {
  const costLine = costsQuery.isPending
    ? <p className="text-sm text-muted">Checking cost prices…</p>
    : costGapCount === null
      ? <p className="text-sm text-warning" role="status">Cost prices could not be loaded, so meals without one are not counted.</p>
      : <GapLine count={costGapCount} gap="no cost price" doneText="Every available meal has a cost price." onShow={() => onShow(MEAL_SLOT_GAP_FILTERS.noCost)} />;
  return <Panel className="mt-4 p-4 sm:p-5" aria-labelledby="meal-plan-data-heading"><h2 id="meal-plan-data-heading" className="font-semibold text-brand-950">Meal plan data</h2><p className="mt-1 text-sm text-muted">Meal plan swaps and pricing need a cost price and at least one swap slot on every available meal.</p><div className="mt-3 grid gap-2">{costLine}<GapLine count={slotGapCount} gap="no swap slots" doneText="Every available meal has at least one swap slot." onShow={() => onShow(MEAL_SLOT_GAP_FILTERS.noSlots)} /></div></Panel>;
}

/** One gap count line with a "Show them" filter shortcut. */
function GapLine({ count, gap, doneText, onShow }) {
  if (count === 0) return <p className="text-sm text-success">{doneText}</p>;
  return <div className="flex flex-wrap items-center gap-3"><p className="text-sm font-semibold text-warning">{mealCountPhrase(count)} {gap}.</p><Button size="small" variant="secondary" onClick={onShow}>Show them</Button></div>;
}
const emptyCatalogRecords = Object.freeze([]);

/** Coordinates catalog filters, editors, availability actions, and deletion. */
export function MenuPage() {
  const categoriesQuery = useCategories();
  const productsQuery = useProducts();
  const costsQuery = useMealCosts();
  const addonsQuery = useAddons();
  const createMutation = useCreateProduct();
  const updateMutation = useUpdateProduct();
  const statusMutation = useUpdateProductStatus();
  const deleteMutation = useDeleteProduct();
  const mutateStatus = statusMutation.mutateAsync;
  const deleteMeal = deleteMutation.mutateAsync;
  const { notify } = useToast();
  const [searchParams] = useSearchParams();
  const [filters, setFilters] = useState(() => filtersFromLink(searchParams));
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorType, setEditorType] = useState("standard");
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [addonsOpen, setAddonsOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [archiveProduct, setArchiveProduct] = useState(null);
  const [statusPendingId, setStatusPendingId] = useState(null);
  const statusOperationInFlight = useRef(false);
  const rankingQuery = useBestSellerRanking();
  const bestSellerMutation = useSetProductBestSeller();
  const clearPicksMutation = useClearBestSellerPicks();
  const setBestSeller = bestSellerMutation.mutateAsync;
  const [bestSellerPendingId, setBestSellerPendingId] = useState(null);

  const categories = categoriesQuery.data || emptyCatalogRecords;
  const products = productsQuery.data || emptyCatalogRecords;
  const addons = addonsQuery.data || emptyCatalogRecords;
  // Cost prices are admin-only and loaded separately from products. If they
  // fail to load (for example a permission error) the menu still works.
  const costIndex = useMemo(() => indexMealCosts(costsQuery.data), [costsQuery.data]);
  const filteredProducts = useMemo(() => filterProducts(products, filters, { costIndex }), [costIndex, filters, products]);
  const costGapCount = countCostGaps(products, costIndex);
  const slotGapCount = countSlotGaps(products);
  const groupedCount = products.filter((product) => product.product_type === "grouped").length;
  const availableCount = products.filter((product) => product.status === "available").length;
  const attentionCount = products.filter((product) => ["sold_out", "price_pending", "unavailable"].includes(product.status)).length;
  const unconfirmedAllergenCount = countUnconfirmedAllergenMeals(products);
  const bestSellerPreview = useMemo(() => previewBestSellers(products, rankingQuery.data), [products, rankingQuery.data]);
  const queryError = categoriesQuery.error || productsQuery.error || addonsQuery.error;
  const loading = categoriesQuery.isPending || productsQuery.isPending || addonsQuery.isPending;

  const openCreate = (type) => {
    setEditingProduct(null);
    setEditorType(type);
    setEditorOpen(true);
  };

  const openEdit = useCallback((product) => {
    setEditingProduct(product);
    setEditorType(product.product_type);
    setEditorOpen(true);
  }, []);

  const applyStatusAction = useCallback(async (product, action) => {
    if (statusOperationInFlight.current) return;
    if (action === "delete" && !window.confirm(`Permanently delete ${product.name}? This removes its variants and add-on assignments. Historical order snapshots will remain intact.`)) return;
    statusOperationInFlight.current = true;
    setStatusPendingId(product.id);
    try {
      const status = action === "delete" ? null : nextProductStatus(product, action);
      if (action === "delete") await deleteMeal(product);
      else await mutateStatus({ id: product.id, status });
      const messages = {
        mark_available: "marked available",
        mark_sold_out: "marked sold out",
        hide: "hidden",
        show: status === "price_pending" ? "shown as price pending" : status === "unavailable" ? "shown but unavailable" : "shown and available",
        restore: "restored as hidden",
        delete: "permanently deleted",
      };
      notify(`${product.name} was ${messages[action]}.`);
    } catch (error) {
      notify(catalogErrorMessage(error), "error");
    } finally {
      statusOperationInFlight.current = false;
      setStatusPendingId(null);
    }
  }, [deleteMeal, mutateStatus, notify]);

  const toggleBestSeller = useCallback(async (product) => {
    const isFeatured = product.is_featured !== true;
    setBestSellerPendingId(product.id);
    try {
      await setBestSeller({ id: product.id, isFeatured });
      notify(isFeatured ? `${product.name} was picked as a best seller.` : `${product.name} was removed from best sellers.`);
    } catch (error) {
      notify(catalogErrorMessage(error), "error");
    } finally {
      setBestSellerPendingId(null);
    }
  }, [notify, setBestSeller]);

  const clearBestSellers = async () => {
    if (!window.confirm("Remove every best-seller pick? The home page will go back to ranking meals by recent sales.")) return;
    try {
      await clearPicksMutation.mutateAsync();
      notify("Best sellers are automatic again.");
    } catch (error) {
      notify(catalogErrorMessage(error), "error");
    }
  };

  const confirmArchive = async () => {
    if (!archiveProduct || statusOperationInFlight.current) return;
    statusOperationInFlight.current = true;
    const product = archiveProduct;
    setStatusPendingId(product.id);
    try {
      await statusMutation.mutateAsync({ id: product.id, status: nextProductStatus(product, "archive") });
      notify(`${product.name} was archived.`);
      setArchiveProduct(null);
    } catch (error) {
      notify(catalogErrorMessage(error), "error");
    } finally {
      statusOperationInFlight.current = false;
      setStatusPendingId(null);
    }
  };

  const retry = () => Promise.all([categoriesQuery.refetch(), productsQuery.refetch(), addonsQuery.refetch()]);
  const closeEditor = () => setEditorOpen(false);

  return <><AdminPageHeader eyebrow="Catalog management" title="Menu" description="Construct standard meals, grouped meals, variants, shared add-ons, and Storage-backed images from one protected workspace." actions={<><Button variant="secondary" onClick={() => setCategoriesOpen(true)}><FolderCog className="size-4" aria-hidden="true" />Categories</Button><Button variant="secondary" onClick={() => setAddonsOpen(true)}><Puzzle className="size-4" aria-hidden="true" />Add-ons</Button><Button variant="secondary" onClick={() => openCreate("grouped")} disabled={!categories.length}><Layers3 className="size-4" aria-hidden="true" />Add grouped meal</Button><Button onClick={() => openCreate("standard")} disabled={!categories.length}><Plus className="size-4" aria-hidden="true" />Add standard meal</Button></>} /><div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5"><MetricCard label="All meals" value={String(products.length)} detail="Standard and grouped parents" /><MetricCard label="Grouped meals" value={String(groupedCount)} detail="Variants managed independently" /><MetricCard label="Available" value={String(availableCount)} detail="Currently orderable parent states" /><MetricCard label="Needs attention" value={String(attentionCount)} detail="Sold out, pending or unavailable" /><MetricCard label="Allergens to confirm" value={String(unconfirmedAllergenCount)} detail={unconfirmedAllergenCount ? "Meals not yet confirmed; use the Allergens filter" : "Every meal is confirmed"} /></div>{productsQuery.isSuccess && products.length ? <MealPlanDataGaps costGapCount={costGapCount} slotGapCount={slotGapCount} costsQuery={costsQuery} onShow={(gaps) => setFilters({ ...initialFilters, gaps })} /> : null}{productsQuery.isSuccess && products.length ? <BestSellersPanel preview={bestSellerPreview} rankingQuery={rankingQuery} pendingId={bestSellerPendingId} clearing={clearPicksMutation.isPending} onUnpick={toggleBestSeller} onClear={clearBestSellers} /> : null}<div className="mt-6"><ProductFilters filters={filters} categories={categories} onChange={setFilters} costsAvailable={costsQuery.isSuccess} /></div><div className="mt-5">{loading ? <LoadingState title="Loading catalog" message="Fetching categories, products, variants, and add-ons from Supabase." /> : queryError ? <ErrorState title="Unable to load the catalog" message={catalogErrorMessage(queryError)} action={<Button variant="secondary" onClick={retry}>Try again</Button>} /> : products.length === 0 ? <EmptyState title="No meals yet" message="Create a standard or grouped meal after at least one category is available." action={<Button onClick={() => openCreate("standard")} disabled={!categories.length}>Add standard meal</Button>} /> : filteredProducts.length === 0 ? <EmptyState title="No products match these filters" message="Clear the search and filters to return to the complete menu." action={<Button variant="secondary" onClick={() => setFilters(initialFilters)}>Clear filters</Button>} /> : <ProductList products={filteredProducts} costIndex={costIndex} statusPendingId={statusPendingId} onEdit={openEdit} onStatusAction={applyStatusAction} onArchive={setArchiveProduct} bestSellerPendingId={bestSellerPendingId} canPickMoreBestSellers={bestSellerPreview.canPickMore} onToggleBestSeller={toggleBestSeller} />}</div><ProductEditorDialog open={editorOpen && editorType === "standard"} onClose={closeEditor} product={editingProduct} categories={categories} addons={addons} mutation={editingProduct ? updateMutation : createMutation} onSaved={(product) => notify(`${product.name} was ${editingProduct ? "updated" : "created"}.`)} /><GroupedProductEditorDialog open={editorOpen && editorType === "grouped"} onClose={closeEditor} product={editingProduct} categories={categories} addons={addons} onSaved={notify} /><CategoryManagerDialog open={categoriesOpen} onClose={() => setCategoriesOpen(false)} categories={categories} loading={categoriesQuery.isPending} queryError={categoriesQuery.error} /><AddonManagerDialog open={addonsOpen} onClose={() => setAddonsOpen(false)} addons={addons} onSaved={notify} /><Dialog open={Boolean(archiveProduct)} onClose={() => { if (!statusPendingId) setArchiveProduct(null); }} title={`Archive ${archiveProduct?.product_type === "grouped" ? "grouped" : "standard"} meal`} description="Archiving removes this meal from customer-facing catalog results. It can be restored later as hidden." footer={<><Button variant="ghost" onClick={() => setArchiveProduct(null)} disabled={Boolean(statusPendingId)}>Cancel</Button><Button variant="destructive" busy={Boolean(statusPendingId)} onClick={confirmArchive}>Archive meal</Button></>}><p className="text-sm leading-6 text-muted">Archive <strong className="text-brand-950">{archiveProduct?.name}</strong>? Existing historical order snapshots are unaffected.</p></Dialog></>;
}
