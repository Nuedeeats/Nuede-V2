import { useState } from "react";
import { Button } from "../../../components/ui/Button.jsx";
import { EmptyState, ErrorState } from "../../../components/ui/FeedbackStates.jsx";
import { useToast } from "../../../components/ui/toastContext.js";
import { useCart } from "../../cart/context/cartContext.js";
import { MenuProductCard } from "../../menu/components/MenuProductCard.jsx";
import { MenuSkeleton } from "../../menu/components/MenuSkeleton.jsx";
import { ProductDetailDialog } from "../../product-detail/components/ProductDetailDialog.jsx";
import { buildProductConfiguration } from "../../product-detail/utils/customizationModel.js";
import { ScrollCarousel } from "./ScrollCarousel.jsx";

/**
 * Renders the home page meal carousel: the chosen `products` (best sellers, or
 * the first menu meals) from the live menu `query`, which owns loading/errors.
 */
export function FeaturedMeals({ query, products: shown, loading = query.isPending, label = "featured meals" }) {
  const [selection, setSelection] = useState(null);
  const { addItem } = useCart();
  const { notify } = useToast();
  const menuProducts = query.data || [];
  const products = shown || menuProducts.slice(0, 8);
  const selected = selection ? menuProducts.find((product) => product.id === selection.id) || { ...selection, status: "hidden", menuStatus: "unavailable", isOrderable: false } : null;
  const configured = (configuration) => {
    const result = addItem(configuration);
    if (!result.changed) { notify("This quantity could not be added. Please review your basket.", "error"); return; }
    notify(result.persisted ? "Meal added to your basket." : "Meal added, but we couldn't save the change for your next visit.", result.persisted ? "success" : "error");
  };
  const quickAdd = (product) => {
    if (product.isGrouped || product.addons.length) { setSelection(product); return; }
    const result = buildProductConfiguration({ product, quantity: 1 });
    if (!result.valid) { notify(result.issues[0].message, "error"); return; }
    configured(result.configuration);
  };
  if (query.isError) return <ErrorState title="Featured meals are unavailable" message="Please check your connection and try again." action={<Button onClick={() => query.refetch()}>Try again</Button>} />;
  if (loading) return <MenuSkeleton />;
  if (!products.length) return <EmptyState title="The menu is being prepared" message="There are no featured meals to show right now. Please check back soon." />;
  return <><ScrollCarousel label={label}>{products.slice(0, 8).map((product) => <div key={product.id} className="flex w-[85%] shrink-0 snap-start flex-col sm:w-[calc((100%-2rem)/2)] lg:w-[calc((100%-6rem)/3)] [&>article]:flex-1"><MenuProductCard product={product} onOpenDetails={setSelection} /><Button className="mt-5 w-full" variant="secondary" disabled={!product.isOrderable} onClick={() => quickAdd(product)} aria-label={`${product.isGrouped || product.addons.length ? "Choose options for" : "Quick add"} ${product.name}`}>{product.isGrouped || product.addons.length ? "Choose options" : "Quick add to basket"}</Button></div>)}</ScrollCarousel>
    {selected ? <ProductDetailDialog key={selected.id} product={selected} open onClose={() => setSelection(null)} onConfigured={configured} /> : null}
  </>;
}
