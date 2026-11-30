import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";

import App from "./App.jsx";
import { mealPlanQueryKeys } from "./features/meal-plans/hooks/useMealPlans.js";
import { menuQueryKeys } from "./features/menu/hooks/useMenu.js";
import { createStorefrontQueryClient } from "./lib/queryClient.js";
import { StorefrontErrorBoundary } from "./pages/StorefrontErrorPage.jsx";
import "./styles.css";

const root = document.getElementById("root");
const dataNode = document.getElementById("nuede-prerender-data");
let prerenderData = null;
try { prerenderData = dataNode ? JSON.parse(dataNode.textContent) : null; } catch { /* The live queries remain the safe fallback. */ }
const queryClient = createStorefrontQueryClient();
if (prerenderData) {
  queryClient.setQueryData(menuQueryKeys.categories, prerenderData.categories || []);
  queryClient.setQueryData(menuQueryKeys.products, prerenderData.products || []);
  queryClient.setQueryData(menuQueryKeys.redirects, prerenderData.redirects || []);
  queryClient.setQueryData(mealPlanQueryKeys.all, prerenderData.mealPlans || []);
  queryClient.setQueryData(menuQueryKeys.bestSellers, prerenderData.bestSellers || []);
  // The prerendered data dates from the build. Mark it stale (without fetching yet) so each query
  // shows it for hydration and then loads the live data as soon as its page mounts, instead of
  // trusting the build's snapshot for the first 30 seconds (for example, best sellers missing).
  queryClient.invalidateQueries({ refetchType: "none" });
  globalThis.__NUEDE_PRERENDER_HYDRATION__ = true;
}
const application = (
  <StrictMode>
    <StorefrontErrorBoundary>
      <App queryClient={queryClient} />
    </StorefrontErrorBoundary>
  </StrictMode>
);
if (root.hasChildNodes() && prerenderData) hydrateRoot(root, application);
else createRoot(root).render(application);
