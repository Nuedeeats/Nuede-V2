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
