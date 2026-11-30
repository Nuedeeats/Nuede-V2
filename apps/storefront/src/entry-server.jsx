import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import App from "./App.jsx";
import { StorefrontErrorBoundary } from "./pages/StorefrontErrorPage.jsx";
import { createStorefrontQueryClient } from "./lib/queryClient.js";
import { getBestSellerRanking, getCategories, getMenuProducts, getProductSlugRedirects } from "./features/menu/api/menuApi.js";
import { menuQueryKeys } from "./features/menu/hooks/useMenu.js";
import { getPublicMealPlans } from "./features/meal-plans/api/mealPlansApi.js";
import { mealPlanQueryKeys } from "./features/meal-plans/hooks/useMealPlans.js";
import { createSeoMetadata } from "./features/seo/utils/seoMetadata.js";
import { breadcrumbSchema, faqSchema, mealPlanSchema, organizationSchema, productSchema, websiteSchema } from "./features/seo/schema/structuredData.js";
import { faqs } from "./features/content/config/storefrontContent.js";

/**
 * Loads the public catalog and published meal plans for prerendering. In a
 * strict (production) build a failed redirect or plan read fails the build;
 * otherwise it falls back to none. Zero published plans is always valid: the
 * meal plans page then says the plans are being prepared.
 */
export async function loadPrerenderCatalog({ strictRedirects = false, strictMealPlans = false } = {}) {
  const redirectsQuery = getProductSlugRedirects().catch((error) => { if (strictRedirects) throw error; return []; });
  const mealPlansQuery = getPublicMealPlans().catch((error) => {
    if (strictMealPlans) throw error;
    console.warn("SEO build: meal plans unavailable; prerendering without plan pages.");
    return [];
  });
  // Best sellers are never fatal: without them the home page falls back to the
  // first menu meals, and the browser loads the live ranking after hydration.
  const bestSellersQuery = getBestSellerRanking().catch(() => {
    console.warn("SEO build: best sellers unavailable; prerendering the home page without them.");
    return [];
  });
  const [categories, products, redirects, mealPlans, bestSellers] = await Promise.all([getCategories(), getMenuProducts(), redirectsQuery, mealPlansQuery, bestSellersQuery]);
  return { categories, products, redirects, mealPlans, bestSellers };
}

export function seoForPath(pathname, products, mealPlans = []) {
  const metadata = createSeoMetadata(pathname, products, mealPlans);
  const schemas = [];
  if (pathname === "/") schemas.push(websiteSchema(), organizationSchema());
  if (pathname === "/faq") schemas.push(faqSchema(faqs));
  const product = products.find((item) => `/menu/${item.slug}` === pathname);
  if (product) schemas.push(productSchema(product), breadcrumbSchema([{ name: "Home", path: "/" }, { name: "Menu", path: "/menu" }, { name: product.name, path: pathname }]));
  const mealPlan = mealPlans.find((item) => `/meal-plans/${item.slug}` === pathname);
  if (mealPlan) schemas.push(mealPlanSchema(mealPlan), breadcrumbSchema([{ name: "Home", path: "/" }, { name: "Meal plans", path: "/meal-plans" }, { name: mealPlan.name, path: pathname }]));
  return { metadata, schemas: schemas.filter(Boolean) };
}

export function render(pathname, catalog) {
  const queryClient = createStorefrontQueryClient();
  queryClient.setQueryData(menuQueryKeys.categories, catalog.categories);
  queryClient.setQueryData(menuQueryKeys.products, catalog.products);
  queryClient.setQueryData(menuQueryKeys.redirects, catalog.redirects);
  queryClient.setQueryData(mealPlanQueryKeys.all, catalog.mealPlans || []);
  queryClient.setQueryData(menuQueryKeys.bestSellers, catalog.bestSellers || []);
  return renderToString(<StrictMode><StorefrontErrorBoundary><App location={pathname} queryClient={queryClient} /></StorefrontErrorBoundary></StrictMode>);
}
