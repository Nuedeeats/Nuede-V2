import { loadOrderContext, validateOrderContext } from "./catalog.js";
import { loadFixedMealPlan, validateMealPlanContext } from "./mealPlan.js";
import { persistOrderAtomically } from "./persistence.js";
import { flattenOrderItems } from "./request.js";
import { buildSuccessResponse } from "./response.js";
import { parseCheckoutRequest } from "./schema.js";
import { buildOrderSnapshot } from "./snapshots.js";

/**
 * Runs the authoritative order pipeline from untrusted checkout input to persistence.
 * Cart orders flatten their submitted selections; meal-plan orders load the
 * fixed plan from the database and recompute its allergen swaps and price
 * with the shared quote (Meal Plan v2). Swapped meals then pass the same
 * per-meal availability checks as originals.
 * Dependencies are injectable so each trust-boundary stage can be tested in isolation.
 */
export async function createAuthoritativeOrder(candidate, client, dependencies = {}) {
  const loadContext = dependencies.loadContext || loadOrderContext;
  const loadMealPlan = dependencies.loadMealPlan || loadFixedMealPlan;
  const persist = dependencies.persist || persistOrderAtomically;
  // Keep the trust boundary linear: accept only the selection contract, reload
  // every mutable commercial value, validate relationships, calculate, snapshot,
  // and finally persist. Reordering these stages can make browser data authoritative.
  const request = parseCheckoutRequest(candidate);
  const mealPlan = request.orderType === "meal_plan"
    ? await loadMealPlan(client, request, { now: dependencies.now })
    : null;
  const sourceItems = mealPlan ? mealPlan.items : flattenOrderItems(request);
  const context = await loadContext(client, request, sourceItems);
  // Every plan meal still passes the same per-meal availability checks as a basket line.
  const validated = mealPlan
    ? validateMealPlanContext(request, sourceItems, context)
    : validateOrderContext(request, sourceItems, context);
  const snapshot = buildOrderSnapshot(request, validated, mealPlan);
  const persisted = await persist(client, snapshot);
  return buildSuccessResponse(request, snapshot, persisted);
}
