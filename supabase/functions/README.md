# Edge Functions

Cycle 12 introduced the server-authoritative order engine under `_shared/order`. (Its original standalone `create-order` endpoint was removed on 26 November 2026, payment review gap 5; orders are now created only through `create-whatsapp-order` and `initialize-paystack`.) The engine delegates request validation, batched catalog loading, business validation, pricing, nutrition, snapshot construction, response formatting, and persistence to focused modules under `_shared/order`.

The checkout functions read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only from the Edge runtime. It uses the service role to read hidden/current catalog state and invoke the backend-only `create_order_atomic(jsonb, jsonb)` RPC. Browser applications must never import this code or receive the service-role key.

The public checkout functions intentionally have gateway JWT verification disabled because V2 checkout is anonymous. Each treats the entire body as hostile, applies a strict Zod contract, and grants no direct order-table or persistence-RPC privilege to public roles.

Cycle 13 adds `create-whatsapp-order`, a narrow JavaScript entrypoint that accepts only `paymentMethod = "whatsapp"`. It delegates permanent creation to the same Cycle 12 engine, so the current checkout setting, catalog, product/variant/add-on relationships, delivery zone, pricing, nutrition, snapshots, statuses, and atomic persistence remain shared authority. Only after that engine returns a permanent reference does the function derive a deterministic message and `wa.me` URL from the authoritative response.

Set `NUEDE_WHATSAPP_NUMBER` in the Edge runtime to the approved business number in international E.164-style form, for example `2348000000000` (digits after an optional leading `+`; no local leading zero). This is backend configuration and must not be supplied by the browser. Missing or invalid configuration returns `WHATSAPP_CONFIGURATION_ERROR` before persistence.

The normal response contains the permanent order plus `{ whatsapp: { message, url } }`. If unexpected handoff formatting fails after persistence, the function keeps the order and returns `WHATSAPP_HANDOFF_FAILED` with a minimal recovery payload containing its reference and statuses. Logs contain error code/stage and, only for that recovery case, the order reference; customer details and message contents are not logged.

Cycle 13 creates no payment row and does not mark WhatsApp revenue as paid.

Cycle 14 adds three anonymous HTTP entrypoints backed by the service role:

- `initialize-paystack` accepts only the strict selection-only Paystack checkout contract, delegates catalog/settings validation and repricing to the Cycle 12 engine, atomically creates the order plus pending payment attempt, and then initializes hosted checkout with the backend-only Paystack secret.
- `paystack-webhook` reads the raw body, validates `x-paystack-signature` with HMAC SHA-512 before parsing or mutation, validates the event shape, and sends known charge results through the atomic reconciliation RPC.
- `verify-paystack-payment` treats the browser reference only as a lookup key. Known non-terminal attempts are checked server-to-server with Paystack and reconciled before a minimal safe result is returned.

Required backend secrets/configuration are `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PAYSTACK_SECRET_KEY`, and `NUEDE_STOREFRONT_URL`. `NUEDE_WHATSAPP_NUMBER` is optional for the verified post-payment contact link. Paystack uses the same secret key for API authentication and webhook signing; there is no separate browser or webhook secret. Configure the deployed `paystack-webhook` URL in the Paystack dashboard and keep all keys out of Vite variables.

## Payment review hardening (26 November 2026)

- **Rate limits.** `create-whatsapp-order` and `initialize-paystack` share a budget of 20 order attempts per visitor (hashed IP) per 10 minutes; `verify-paystack-payment` allows 60 checks per 10 minutes. Excess requests get HTTP 429 `RATE_LIMITED`. Budgets live in `_shared/rateLimit.js`; counters use `public.consume_rate_limit`. The limiter fails open so a limiter fault never blocks sales.
- **Order caps.** At most 50 of one meal per line, 30 lines per basket, and a ₦5,000,000 order total (`packages/validation/src/orderLimits.js`).
- **Refunds.** `paystack-webhook` records `refund.processed` events through `record_paystack_refund_atomic`. Partial refunds reduce analytics revenue; a full refund marks the payment and order `refunded`.
- **Failed is not final.** `verify-paystack-payment` re-checks failed attempts with Paystack, and "abandoned" stays pending, because a customer can retry on the same hosted checkout.

## Meal Plan v2: `quote-meal-plan` and the meal-plan order path (Cycle 9)

Release together with Meal Plan v2 cycles 10–12. After this cycle the server charges calculated plan prices, but the storefront still shows the old fixed price until Cycle 10.

- **Shared quote (`_shared/order/mealPlanQuote.js`).**
  - `loadMealPlanQuoteContext` reads, with the service role and in a fixed 7 queries:
    - the plans and their schedules;
    - every available meal (swap candidates) and every scheduled meal;
    - all options of those meals;
    - all `meal_costs`;
    - the `meal_plan_pricing_settings` row.

    A request for hidden or unknown plans only reads the plans and schedules.
  - Meals in a disabled category stay schedulable but are never used as swaps.
  - `quoteMealPlan` runs `substitutePlanMeals` → `priceMealPlan` → `mealPlanQuoteSignature` from `packages/domain`.
  - `toPublicQuote` is the only customer-facing shape, an explicit allowlist: `id`, `schedule`, `unresolved`, `planAllergens`, `mealsTotalKobo`, `discountKobo`, `subtotalKobo`, `appliedDiscountBps` and `quoteSignature`.
  - This module is the only Edge Function code that reads cost prices or margin settings.
- **`quote-meal-plan`** is an anonymous POST endpoint (`verify_jwt = false`).
  - It handles CORS, has an 8 KiB body limit, and has its own rate limit: 120 requests per visitor per 10 minutes, in the `meal_plan_quote` bucket.
  - Input: `{ mealPlanIds: uuid[1..10], allergies: allergenKey[] }`, a strict Zod schema in `@nuede/validation/meal-plan-quote`.
  - Output: `{ quotes: [publicQuote | { id, error }] }`.
  - Only published plans (`available` or `sold_out`) are quoted. A hidden or unknown plan gets `MEAL_PLAN_NOT_AVAILABLE`, and a plan with a missing or unpriced meal gets `MEAL_PLAN_MEAL_UNAVAILABLE`; neither fails the batch.
  - Nothing is persisted. Logs hold the error code and stage only, never the allergies.
  - Other methods get 405 `METHOD_NOT_ALLOWED`; a bad body gets 400 `INVALID_REQUEST` or `INVALID_JSON`, and 413 when it is too large.
- **Meal-plan checkout** (both `create-whatsapp-order` and `initialize-paystack`) now requires `quoteSignature`, the signature of the quote the customer saw. The engine reloads everything and recomputes the quote with the customer's selected allergens, then:
  - **422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`** when any slot has no safe, confirmed swap. The message names each day, slot and allergen and gives the dietitian's number; `details` lists each slot. Selected allergens can no longer be acknowledged away.
  - **500 `ORDER_CREATION_FAILED`** (stage `meal_plan_safety`) if the independent safety re-check finds a selected allergen, an unconfirmed meal or a missing meal after substitution. This is the last line of defence, and nothing is persisted.
  - **409 `MEAL_PLAN_QUOTE_CHANGED`** when the signature differs. `details[0].quote` holds the fresh public quote.
  - **422 `ALLERGY_ACKNOWLEDGEMENT_REQUIRED`** only for non-empty "other allergies" (A9).
  - Swapped meals pass the same per-meal availability checks as originals (409 `MEAL_PLAN_MEAL_UNAVAILABLE`). If a meal price changes between the quote read and the order read, the order fails with 500 `ORDER_CREATION_FAILED` (stage `pricing`) and can be retried.
- **Snapshot and response.**
  - `subtotal_kobo` is the quote's subtotal, and delivery is still the zone fee × days. Each line keeps its own price, and swapped lines record the replaced meal and the forcing allergens.
  - The order stores the meals total, discount, applied basis points, cost total, pricing flags and swap count. The cost total and flags are admin-only.
  - The response's `mealPlan` adds `mealsTotalKobo`, `discountKobo`, `subtotalKobo`, `appliedDiscountBps` and `substitutions`, never costs or flags.
  - The WhatsApp message lists each swap ("Day 2 · Lunch: X (swapped from Y – dairy)") and itemises the meals total, the meal-plan discount with its percentage, the plan price, delivery and the total.
  - Paystack charges the persisted order total unchanged.
