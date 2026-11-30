import { MEAL_PLAN_QUOTE_MAX_PLANS, mealPlanQuoteRequestSchema } from "@nuede/validation/meal-plan-quote";

import { normalizeQuoteResponse } from "./mealPlanQuoteModel.js";

// Meal Plan v2 (Cycle 10): the transport-independent part of a quote
// request, so it can be tested without the browser's Supabase client.

export class MealPlanQuoteError extends Error {
  constructor(message, { code = "MEAL_PLAN_QUOTE_FAILED", cause } = {}) {
    super(message, { cause });
    this.name = "MealPlanQuoteError";
    this.code = code;
  }
}

/** Reads the structured error code of a failed function response, if any. */
async function functionErrorCode(error) {
  const response = error?.context;
  if (!response || typeof response.clone !== "function") return null;
  try {
    return (await response.clone().json())?.error?.code ?? null;
  } catch {
    return null;
  }
}

/** Splits plan IDs into batches the endpoint accepts. */
function batches(ids) {
  const groups = [];
  for (let index = 0; index < ids.length; index += MEAL_PLAN_QUOTE_MAX_PLANS) groups.push(ids.slice(index, index + MEAL_PLAN_QUOTE_MAX_PLANS));
  return groups;
}

/**
 * Quotes plans for the selected allergens through `invoke(body)` (which
 * returns `{ data, error }` like the Supabase Functions client) and returns
 * a `Map` of plan ID → `{ status: "ok", quote }` or `{ status: "error", code }`
 * for every requested plan. Only `{ mealPlanIds, allergies }` is sent; more
 * than ten plans are quoted in parallel batches. Throws `MealPlanQuoteError`
 * when a request itself fails (network, rate limit).
 *
 * @param {{ mealPlanIds: string[], allergies: string[] }} input
 * @param {(body: { mealPlanIds: string[], allergies: string[] }) => Promise<{ data: unknown, error: unknown }>} invoke
 */
export async function requestMealPlanQuotes({ mealPlanIds, allergies }, invoke) {
  const ids = [...new Set(mealPlanIds)];
  const responses = await Promise.all(batches(ids).map(async (group) => {
    const body = mealPlanQuoteRequestSchema.parse({ mealPlanIds: group, allergies: [...allergies] });
    const { data, error } = await invoke(body);
    if (error) {
      const code = await functionErrorCode(error);
      throw new MealPlanQuoteError(code === "RATE_LIMITED"
        ? "We've received a lot of requests from your connection. Please wait a few minutes and try again."
        : "We couldn't check this plan's price right now. Please try again.", { code: code || "MEAL_PLAN_QUOTE_FAILED", cause: error });
    }
    return normalizeQuoteResponse(data, group);
  }));
  return new Map(responses.flatMap((entries) => [...entries]));
}
