import { formatKobo } from "@nuede/domain/currency";
import { formatNutritionValue } from "@nuede/domain/nutrition";
import { Layers3 } from "lucide-react";
import { memo } from "react";

import { Button } from "../../../components/ui/Button.jsx";
import { Badge, Card } from "../../../components/ui/Surface.jsx";
import { FavoriteButton } from "../../saved-meals/components/FavoriteButton.jsx";
import { ProductImage } from "./ProductImage.jsx";
import { Link } from "react-router-dom";
import { productPath } from "../../../app/routePaths.js";

const statusPresentation = {
  available: { label: "Available", tone: "success", message: "Ready to order" },
  sold_out: { label: "Sold out", tone: "warning", message: "Currently sold out" },
  price_pending: { label: "Price pending", tone: "warning", message: "Ordering opens when pricing is confirmed" },
  unavailable: { label: "Unavailable", tone: "neutral", message: "Not available to order" },
};

/** Renders the card's compact calorie/protein preview and completeness state. */
/** Renders the compact nutrition preview shown on a menu card. */
function NutritionPreview({ nutrition, complete }) {
  const values = [
    nutrition.calories === null ? null : formatNutritionValue("calories", nutrition.calories, { includeLabel: true }),
    nutrition.proteinG === null ? null : formatNutritionValue("proteinG", nutrition.proteinG, { includeLabel: true }),
    nutrition.carbohydratesG === null ? null : formatNutritionValue("carbohydratesG", nutrition.carbohydratesG, { includeLabel: true }),
    nutrition.fatG === null ? null : formatNutritionValue("fatG", nutrition.fatG, { includeLabel: true }),
  ].filter(Boolean);

  if (!values.length) return <p className="text-[0.8125rem] leading-7 text-muted">Nutrition details unavailable</p>;
  return (
    <div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] leading-7 text-muted">{values.map((value) => <span key={value}>{value}</span>)}</p>
      {!complete ? <p className="label-caps mt-1 text-[0.625rem] font-medium text-warning">Partial nutrition information</p> : null}
    </div>
  );
}

// Catalog objects and the menu's state setter are stable across dialog updates.
// Keep unchanged card work out of opening, closing and basket context commits.
/** Renders one memoized catalog product card and its save/customize actions. */
export const MenuProductCard = memo(function MenuProductCard({ product, onOpenDetails, eager = false }) {
  const status = statusPresentation[product.menuStatus] || statusPresentation.unavailable;
  const price = product.priceKobo === null
    ? product.menuStatus === "price_pending" ? "Price pending" : "Price unavailable"
    : `${product.pricePrefix}${formatKobo(product.priceKobo)}`;

  return (
    <Card className={`image-zoom flex min-w-0 flex-col border-0! bg-transparent! ${product.isOrderable ? "" : "[&_img]:saturate-50"}`} aria-labelledby={`menu-product-${product.id}`}>
      <ProductImage key={product.imageUrl || "missing"} src={product.imageUrl} alt={product.name} eager={eager} className="aspect-[4/5]!" />
      <div className="flex flex-1 flex-col pt-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="label-caps text-micro text-muted">{product.categoryName}</p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Badge tone={status.tone}>{status.label}</Badge>
            <FavoriteButton productId={product.id} productName={product.name} />
          </div>
        </div>
        <h2 id={`menu-product-${product.id}`} className="mt-3 font-display text-xl font-normal leading-snug tracking-tight text-brand-950"><Link className="transition-colors hover:text-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-700" to={productPath(product.slug)}>{product.name}</Link></h2>
        <p className="mt-3 line-clamp-3 flex-1 text-sm leading-7 text-muted">{product.description || "Description coming soon."}</p>
        {product.isGrouped ? (
          <p className="label-caps mt-4 inline-flex items-center gap-2 text-micro font-medium text-brand-700"><Layers3 className="size-4" strokeWidth={1.5} aria-hidden="true" />Choose from {product.variantCount} {product.variantCount === 1 ? "option" : "options"}</p>
        ) : null}
        <div className="mt-6 border-y border-line py-4"><NutritionPreview nutrition={product.nutrition} complete={product.hasCompleteNutrition} /></div>
        <div className="mt-6 flex items-end justify-between gap-4">
          <div><p className="text-[0.9375rem] font-medium text-brand-950">{price}</p><p className="mt-1 text-xs text-muted">{product.isGrouped ? "Varies by meal option" : status.message}</p></div>
          <Button size="small" variant={product.isOrderable ? "primary" : "secondary"} onClick={() => onOpenDetails(product)} aria-label={`${product.isOrderable ? product.isGrouped ? "Choose" : "Customize" : "View details for"} ${product.name}`}>
            {product.isOrderable ? product.isGrouped ? "Choose meal" : "Customize" : "View details"}
          </Button>
        </div>
        {!product.isOrderable ? <span className="sr-only">This meal cannot currently be ordered.</span> : null}
      </div>
    </Card>
  );
});
