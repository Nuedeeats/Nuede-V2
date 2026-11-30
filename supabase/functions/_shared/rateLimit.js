import { corsHeaders } from "./cors.js";

/**
 * Per-visitor request budgets for the public checkout endpoints (gap 6 of the
 * payment review). Limits are generous because many Nigerian mobile users share
 * one carrier IP address; they exist to stop scripted floods, not real buyers.
 */
export const RATE_LIMITS = Object.freeze({
  // Shared by create-whatsapp-order and initialize-paystack: one visitor may
  // start at most 20 orders in any 10-minute window.
  checkout: Object.freeze({ bucket: "checkout", limit: 20, windowSeconds: 600 }),
  // The payment page polls a few times per visit; 60 per 10 minutes is ample.
  paymentStatus: Object.freeze({ bucket: "payment_status", limit: 60, windowSeconds: 600 }),
  // quote-meal-plan (Meal Plan v2): the plans page and every allergy change
  // re-quote, so the budget is wider than checkout's.
  mealPlanQuote: Object.freeze({ bucket: "meal_plan_quote", limit: 120, windowSeconds: 600 }),
});

/**
 * Returns the caller's IP address as reported by the hosting proxy, or null.
 * Proxy-set headers are preferred over the first X-Forwarded-For entry, which a
 * client can prefix with its own value.
 */
export function clientAddress(request) {
  const direct = request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip");
  if (direct?.trim()) return direct.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first || null;
}

/** Hashes an IP address so the rate-limit table never stores raw addresses. */
export async function hashSubject(value, cryptoImpl = crypto) {
  const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(`nuede-rate-limit:${value}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Consumes one request from the caller's budget. Returns true when the request
 * may proceed. It fails open (allows the request) when the address is unknown
 * or the limiter itself errors, so a limiter fault can never stop real sales.
 */
export async function consumeRateLimit(client, request, { bucket, limit, windowSeconds }, { logger = console } = {}) {
  const address = clientAddress(request);
  if (!address) return true;
  try {
    const { data, error } = await client.rpc("consume_rate_limit", {
      p_bucket: bucket,
      p_subject_hash: await hashSubject(address),
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (error) throw error;
    return data !== false;
  } catch {
    logger.error("Rate limiter unavailable; request allowed", { bucket });
    return true;
  }
}

/** Builds the 429 response returned when a visitor exceeds a budget. */
export function rateLimitedResponse({ windowSeconds }, { cors = true } = {}) {
  return new Response(JSON.stringify({
    error: { code: "RATE_LIMITED", message: "Too many attempts. Please wait a few minutes and try again." },
  }), {
    status: 429,
    headers: {
      ...(cors ? corsHeaders : {}),
      "Content-Type": "application/json",
      "Retry-After": String(windowSeconds),
    },
  });
}
