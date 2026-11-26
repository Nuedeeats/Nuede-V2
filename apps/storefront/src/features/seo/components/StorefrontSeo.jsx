import { useLocation } from "react-router-dom";
import { faqs } from "../../content/config/storefrontContent.js";
import { useMealPlansQuery } from "../../meal-plans/hooks/useMealPlans.js";
import { useMenu } from "../../menu/hooks/useMenu.js";
import { breadcrumbSchema, faqSchema, mealPlanSchema, organizationSchema, productSchema, websiteSchema } from "../schema/structuredData.js";
import { Seo } from "./Seo.jsx";

/** Selects truthful structured data for the current public route. */
export function StorefrontSeo() {
  const { pathname } = useLocation();
  const products = useMenu().data || [];
  // Plans are needed only for plan pages, so other routes make no plan request.
  const mealPlans = useMealPlansQuery({ enabled: pathname.startsWith("/meal-plans/") }).data || [];
  const product = pathname.startsWith("/menu/") ? products.find((item) => `/menu/${item.slug}` === pathname) : null;
  const structuredData = [];
  if (pathname === "/") structuredData.push(websiteSchema(), organizationSchema());
  if (pathname === "/faq") structuredData.push(faqSchema(faqs));
  if (product) structuredData.push(productSchema(product), breadcrumbSchema([{ name: "Home", path: "/" }, { name: "Menu", path: "/menu" }, { name: product.name, path: pathname }]));
  const mealPlan = pathname.startsWith("/meal-plans/") ? mealPlans.find((item) => `/meal-plans/${item.slug}` === pathname) : null;
  if (mealPlan) structuredData.push(mealPlanSchema(mealPlan), breadcrumbSchema([{ name: "Home", path: "/" }, { name: "Meal plans", path: "/meal-plans" }, { name: mealPlan.name, path: pathname }]));
  return <Seo products={products} mealPlans={mealPlans} structuredData={structuredData} />;
}
