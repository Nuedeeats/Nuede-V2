import { mealPlanQuoteRequestSchema } from "../../../packages/validation/src/mealPlanQuote.js";
import { ALLERGEN_KEYS } from "../../../packages/validation/src/mealPlans.js";

import { corsHeaders } from "../_shared/cors.js";
import { OrderError, publicErrorBody } from "../_shared/order/errors.js";
import { loadMealPlanQuoteContext, QUOTABLE_PLAN_STATUSES, quoteMealPlan, toPublicQuote } from "../_shared/order/mealPlanQuote.js";
import { consumeRateLimit, RATE_LIMITS, rateLimitedResponse } from "../_shared/rateLimit.js";
import { readRequestJson } from "../_shared/requestBody.js";

// Meal Plan v2 (Cycle 9): the public quote the storefront shows before any
// price. Read-only: nothing is persisted, and no customer data (allergies)
// is logged. Every response is shaped by `toPublicQuote`, so cost totals,
// margins and pricing flags never leave the server.

// Ten plan IDs and nine allergens fit easily; anything larger is hostile.
const MAX_BODY_BYTES = 8 * 1024;
const allergenOrder = new Map(ALLERGEN_KEYS.map((key, index) => [key, index]));

/** Serializes a CORS-enabled JSON response for the quote endpoint. */
function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

/** Parses the untrusted body into the strict quote request, or throws a 400. */
export function parseQuoteRequest(candidate) {
  const result = mealPlanQuoteRequestSchema.safeParse(candidate);
  if (result.success) return result.data;
  throw new OrderError("INVALID_REQUEST", "Check the meal plans and allergies and try again.", {
    status: 400,
    stage: "request",
    details: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  });
}

/**
 * Quotes each requested plan for the customer's selected allergens. Hidden or
 * unknown plans get a per-plan `{ id, error: "MEAL_PLAN_NOT_AVAILABLE" }`, and
 * a plan whose meal is missing or unpriced gets `MEAL_PLAN_MEAL_UNAVAILABLE`,
 * so one bad plan never fails the batch. Results keep the request order.
 */
export async function quoteMealPlans(candidate, client, { loadContext = loadMealPlanQuoteContext, quote = quoteMealPlan } = {}) {
  const request = parseQuoteRequest(candidate);
  const allergies = [...request.allergies].sort((left, right) => allergenOrder.get(left) - allergenOrder.get(right));
  const context = await loadContext(client, request.mealPlanIds);
  const quotes = request.mealPlanIds.map((id) => {
    const plan = context.plans.get(id);
    if (!plan || !QUOTABLE_PLAN_STATUSES.includes(plan.status)) return { id, error: "MEAL_PLAN_NOT_AVAILABLE" };
    try {
      return toPublicQuote(quote(context, plan, allergies));
    } catch (error) {
      if (error instanceof OrderError && error.code === "MEAL_PLAN_MEAL_UNAVAILABLE") return { id, error: error.code };
      throw error;
    }
  });
  return { quotes };
}

/** Handles the public quote HTTP contract: POST only, CORS, body limit and rate limit. */
export async function handleQuoteMealPlanRequest(request, {
  client,
  logger = console,
  createQuotes = quoteMealPlans,
  rateLimit = consumeRateLimit,
} = {}) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== "POST") {
    return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST to quote a meal plan." } }, 405);
  }
  if (!await rateLimit(client, request, RATE_LIMITS.mealPlanQuote, { logger })) return rateLimitedResponse(RATE_LIMITS.mealPlanQuote);

  let candidate;
  try {
    candidate = await readRequestJson(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof OrderError) return json(publicErrorBody(error), error.status);
    return json({ error: { code: "INVALID_JSON", message: "Send a valid JSON request body." } }, 400);
  }

  try {
    return json(await createQuotes(candidate, client), 200);
  } catch (error) {
    const safeError = error instanceof OrderError ? error : null;
    // Code and stage only: the request body holds the customer's allergies.
    logger.error("Meal plan quote failed", {
      code: safeError?.code || "ORDER_CREATION_FAILED",
      stage: safeError?.stage || "unknown",
    });
    return json(publicErrorBody(error), safeError?.status || 500);
  }
}
