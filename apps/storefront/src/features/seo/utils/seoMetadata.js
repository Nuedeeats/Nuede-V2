import { seoConfig } from "../config/seoConfig.js";

export const INDEXABLE_STATIC_PATHS = Object.freeze([
  "/", "/menu", "/meal-plans", "/high-protein-meals", "/delivery/abuja", "/about", "/faq", "/contact",
]);
export const NOINDEX_PATHS = Object.freeze(["/saved", "/planner", "/checkout", "/payment"]);

const routeMetadata = {
  "/": [seoConfig.defaultTitle, seoConfig.defaultDescription],
  "/menu": ["Prepared Meals in Abuja | Nuede Menu", "Browse Nuede's current prepared-meal menu in Abuja, with live availability, prices, nutrition, meal options, and eligible add-ons."],
  "/meal-plans": ["Goal-Based Meal Plans in Abuja | Nuede", "Answer two questions about your goal and allergies to get a recommended Nuede meal plan in Abuja. Compare five fixed plans with clear prices, daily menus, nutrition and allergen information."],
  "/high-protein-meals": ["High-Protein Prepared Meals in Abuja | Nuede", "Explore Nuede meals whose published nutrition currently provides at least 30g of protein per displayed meal selection."],
  "/delivery/abuja": ["Prepared Meal Delivery in Abuja | Nuede", "Learn how Nuede prepared-meal delivery works in Abuja, then confirm the currently available area and delivery fee at checkout."],
  "/about": ["About Nuede | Prepared Meals in Abuja", "Learn how Nuede brings prepared meals and practical nutrition information together for customers in Abuja, and five goal-based meal plans matched to each customer's goal and allergies."],
  "/faq": ["Nuede FAQs | Ordering, Meal Plans & Delivery", "Find clear answers about Nuede delivery in Abuja, meal customization, nutrition, payment, ordering, allergies, and our goal-based meal plans."],
  "/contact": ["Contact Nuede | Prepared Meals in Abuja", "Use Nuede's verified, configured contact options for prepared-meal questions, ordering support, feedback, or delivery enquiries in Abuja."],
};

// Real pages that should never be indexed: they get a proper tab title, but
// stay noindex with no canonical link.
const privateRouteMetadata = {
  "/saved": ["Saved Meals | Nuede", "The meals you've saved on this device."],
  "/checkout": ["Checkout | Nuede", "Review your order, add delivery details and choose how to pay."],
  "/payment": ["Payment Status | Nuede", "Check the status of your Nuede payment."],
};

export function absoluteUrl(path = "/") {
  return new URL(path, `${seoConfig.siteUrl}/`).href;
}

export function isIndexableProduct(product) {
  return Boolean(product?.slug && !["hidden", "archived", "price_pending"].includes(product.status));
}

/**
 * Returns whether a public meal plan has its own indexable page (published).
 * Meal Plan v2: plans no longer carry a fixed price, so none is required.
 */
export function isIndexableMealPlan(plan) {
  return Boolean(plan?.slug && ["available", "sold_out"].includes(plan.status));
}

export function createSeoMetadata(pathname, products = [], mealPlans = []) {
  const cleanPath = pathname !== "/" ? pathname.replace(/\/+$/, "") : "/";
  const productMatch = cleanPath.match(/^\/menu\/([^/]+)$/);
  const product = productMatch ? products.find((item) => item.slug === decodeURIComponent(productMatch[1])) : null;
  const planMatch = cleanPath.match(/^\/meal-plans\/([^/]+)$/);
  const mealPlan = planMatch ? mealPlans.find((item) => item.slug === decodeURIComponent(planMatch[1])) : null;
  let title;
  let description;
  let robots = "index,follow";
  let type = "website";
  let image = "";
  let canonicalPath = cleanPath;

  if (product) {
    title = `${product.name} | Prepared Meal in Abuja | Nuede`;
    description = product.description || `View ${product.name}, its current availability, price, nutrition, options, and eligible add-ons from Nuede in Abuja.`;
    robots = isIndexableProduct(product) ? "index,follow" : "noindex,follow";
    type = "product";
    image = product.imageUrl || "";
  } else if (mealPlan) {
    title = `${mealPlan.name} Meal Plan in Abuja | Nuede`;
    description = mealPlan.description || mealPlan.tagline || `View the ${mealPlan.name} meal plan's daily menu, price, nutrition and allergens from Nuede in Abuja.`;
    robots = isIndexableMealPlan(mealPlan) ? "index,follow" : "noindex,follow";
    type = "product";
    image = mealPlan.imageUrl || "";
  } else if (routeMetadata[cleanPath]) {
    [title, description] = routeMetadata[cleanPath];
  } else if (privateRouteMetadata[cleanPath]) {
    [title, description] = privateRouteMetadata[cleanPath];
    canonicalPath = null;
  } else {
    title = "Page not found | Nuede";
    description = "The requested Nuede page could not be found. Explore the current menu or return to the homepage.";
    robots = "noindex,follow";
    canonicalPath = null;
  }
  if (NOINDEX_PATHS.includes(cleanPath)) robots = "noindex,follow";
  if (seoConfig.previewDeployment) robots = "noindex,nofollow";
  const canonical = canonicalPath ? absoluteUrl(canonicalPath) : "";
  return { title, description, robots, canonical, openGraph: { title, description, url: canonical || absoluteUrl("/"), image, type, locale: seoConfig.locale } };
}
