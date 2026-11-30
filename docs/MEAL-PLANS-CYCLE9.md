# Meal Plan v2 — Cycle 9 report: server quote endpoint & order engine

Date: 30 November 2026. Before starting I read the Cycle 6, 7 and 8 reports. None lists a blocker for this cycle, and their open questions are carried forward below.

> ⚠️ **Do not deploy this cycle on its own.** After it, the server charges calculated plan prices and requires a `quoteSignature` on meal-plan checkout. The storefront doesn't send that signature or show the new price until Cycle 10, so **storefront meal-plan checkout fails client-side** (a Zod parse error in `buildCheckoutSubmission`) until Cycle 10 lands. Cart checkout is unaffected. Release cycles 9–12 together.

## What changed

1. **Shared quote: `supabase/functions/_shared/order/mealPlanQuote.js` (9.1).**
   - `loadMealPlanQuoteContext(client, planIds)` reads with the service role in a **fixed 7 queries**, whatever the plan or menu size:
     - plans and schedules;
     - every `available` meal (swap candidates);
     - every scheduled meal;
     - all `meal_costs`;
     - the pricing settings;
     - all options of the loaded meals.

     If none of the requested plans is published, it reads only plans and schedules: no catalog, cost or pricing data.
   - `buildMealPlanQuoteContext(rows)` is the pure part, so tests and the random safety generator run the real server path without a database.
     - It builds the Cycle 8 `MealCatalog`, a names map (for order snapshots), the cost map and the settings.
     - **A meal whose category is disabled keeps its data but gets no swap slots.** It can stay scheduled (A10), but it is never offered as a replacement the customer couldn't see on the menu.
     - Missing or malformed pricing settings are a 500, never "no rules". An unreadable cost counts as missing (A7), never as zero.
   - `quoteMealPlan(context, plan, allergies)` runs `substitutePlanMeals` → `priceMealPlan` → `mealPlanQuoteSignature` and returns the full internal result, including cost total and flags. Engine errors are mapped:
     - a missing or unpriced meal → 409 `MEAL_PLAN_MEAL_UNAVAILABLE`;
     - overflow → 422 `ORDER_VALUE_OUT_OF_RANGE`;
     - anything else → 500.
   - `toPublicQuote(result)` is the **only** customer-facing shape. It copies an explicit allowlist (`PUBLIC_QUOTE_KEYS`): `id`, `schedule` (day, slot, productId, variantId, replaced, reasonAllergens), `unresolved`, `planAllergens`, `mealsTotalKobo`, `discountKobo`, `subtotalKobo`, `appliedDiscountBps` and `quoteSignature`.
   - This file is the only Edge Function code that mentions `meal_costs`, `meal_plan_pricing_settings`, `min_margin_bps` or `cost_kobo`. A test enforces that.
2. **New Edge Function `quote-meal-plan` (9.2).**
   - Files: `index.js`, `handler.js` and `deno.json`, plus a `config.toml` entry (`verify_jwt = false`, like the other anonymous functions).
   - Request handling:
     - POST and OPTIONS only; anything else gets 405 `METHOD_NOT_ALLOWED`;
     - CORS;
     - an 8 KiB body limit (`readRequestJson` now takes an optional limit);
     - a new rate-limit bucket `meal_plan_quote` (120 per visitor per 10 minutes).
   - Input is the strict Zod schema `mealPlanQuoteRequestSchema` in the new `@nuede/validation/meal-plan-quote`: `{ mealPlanIds: uuid[1..10], allergies: allergenKey[] }`.
   - Output is `{ quotes: [publicQuote | { id, error }] }`, in request order.
     - Hidden or unknown plans get `{ id, error: "MEAL_PLAN_NOT_AVAILABLE" }`.
     - A plan with a missing or unpriced meal gets `MEAL_PLAN_MEAL_UNAVAILABLE`.
     - Neither fails the batch. Sold-out plans are quoted.
   - Read-only. Failures log only the code and stage, never the allergies.
3. **Order engine (9.3)**, in `mealPlan.js`, `snapshots.js`, `persistence.js`, `response.js` and `engine.js` (doc only):
   - `assertMealPlanOffered` no longer reads `price_kobo`.
   - `loadFixedMealPlan` uses the shared loader. `resolveFixedMealPlan(request, context, { now, quote })` now takes a quote context rather than the old `{ plan, items, products, variants }` rows. `quote` is injectable so tests can feed a bad result.
   - Rule order:
     1. plan offered (409);
     2. start date (422);
     3. quote; any unresolved slot → **422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`**;
     4. the **defensive re-check** (500);
     5. **signature check** (409 `MEAL_PLAN_QUOTE_CHANGED`);
     6. "other allergies" acknowledgement (422, A9).
   - **No acknowledge-and-order-anyway for selected allergens.** They are swapped or the order is rejected; an acknowledgement changes nothing. `requiresAllergyGuidance` is called with `conflicts: []`, so it is driven by other allergies alone. Its JSDoc is updated. The function itself is unchanged because the pre-v2 storefront still calls it (see open question 3).
   - **Defensive final check** (`assertResolvedPlanSafe`):
     - It re-derives each resolved meal's allergens (meal ∪ option) and confirmation straight from the loaded catalog records, without the engine's helpers.
     - Any selected allergen, unconfirmed meal (when allergies are selected) or missing meal or option → 500 `ORDER_CREATION_FAILED`, stage `meal_plan_safety`. Nothing is persisted.
     - It is commented as the last line of defence.
   - Swapped meals go through `validateMealPlanContext` like originals.
   - **Snapshot:**
     - `subtotal_kobo` is the quote's subtotal; delivery is still zone fee × days.
     - Each line keeps its own `unit_base_price_kobo`.
     - Plan lines carry `replaced_product_id/variant_id/product_name/variant_name` and `substitution_allergens`.
     - The order carries the six `meal_plan_*` pricing columns.
     - Cart payloads have **no** new keys, so they are byte-identical to before.
   - **Consistency guard:** if a meal's price changes between the quote read and the order-time catalog read, the meals total no longer equals the sum of the lines. The order then fails with a retryable 500 `ORDER_CREATION_FAILED` (stage `pricing`) instead of persisting mixed prices.
   - **Response:** `mealPlan` gains `mealsTotalKobo`, `discountKobo`, `subtotalKobo`, `appliedDiscountBps` and `substitutions` (date, slot, new and replaced meal names and IDs, allergens). There are no costs or flags; a test checks the JSON. `appliedDiscountBps` was added beyond the spec's list because the WhatsApp line needs the percentage, and the public quote already exposes it.
4. **WhatsApp (9.4).**
   - A "Meal swaps for your allergies" block after the allergy block, one line per swap, in the spec's format:
     - `Day 2 · Lunch: Chicken Salad Bowl (swapped from Creamy Chicken – dairy)`;
     - an unconfirmed swap reads "– allergens not confirmed".
   - Schedule lines for swapped meals end with " (swapped)".
   - Meal-plan totals read: `Meals total`, `Meal plan discount (10%): −₦…` (only when there is a discount), `Plan price`, `Delivery fee (… × N days)`, `Total`.
   - Cart messages and responses without the breakdown keep `Subtotal`. There was no explicit length limit in `whatsapp.js`; the additions are one short line per swap plus two or three price lines.
5. **Migration (9.5)**: see "Migrations" below.
6. **Paystack (9.6).** `initialize-paystack` already passes `order.totalKobo` (the persisted total) to Paystack, so nothing changed there. The Cycle 14 meal-plan test now proves the provider amount equals the persisted, swapped and discounted total.
7. **Checkout contract.**
   - `mealPlanContractSchema` requires `quoteSignature` (8 lowercase hex characters, `mealPlanQuoteSignatureSchema`).
   - The storefront's `buildCheckoutSubmission` passes through an optional `quoteSignature` argument (one line). `CheckoutPage` does not supply it yet; that is Cycle 10.

## Files touched

| File | Change |
|---|---|
| `supabase/functions/_shared/order/mealPlanQuote.js` | **New.** Loader, pure context builder, `quoteMealPlan`, `toPublicQuote`, `mealNames`. |
| `supabase/functions/quote-meal-plan/{index.js,handler.js,deno.json}` | **New** Edge Function. |
| `supabase/functions/_shared/order/mealPlan.js` | Rewritten resolution rules (above). |
| `supabase/functions/_shared/order/snapshots.js` | Calculated subtotal, v2 order/line columns, consistency guard, public summary. |
| `supabase/functions/_shared/order/persistence.js` | Sends swap fields for plan lines only. |
| `supabase/functions/_shared/order/response.js` | `mealPlan` pricing breakdown and substitutions. |
| `supabase/functions/_shared/order/engine.js` | JSDoc only. |
| `supabase/functions/_shared/whatsapp.js` | Swaps block, "(swapped)" marker, itemised plan price. |
| `supabase/functions/_shared/rateLimit.js` | `RATE_LIMITS.mealPlanQuote`. |
| `supabase/functions/_shared/requestBody.js` | `readRequestJson(request, maxBytes)`; the default is unchanged. |
| `supabase/functions/README.md` | `quote-meal-plan` and the new meal-plan order rules. |
| `supabase/config.toml` | `[functions.quote-meal-plan]`. |
| `packages/validation/src/mealPlanQuote.js` | **New.** Quote request and signature schemas. |
| `packages/validation/src/checkout.js` | Required `quoteSignature` on meal-plan checkout. |
| `packages/validation/package.json` | Export `./meal-plan-quote`. |
| `packages/domain/src/mealPlans.js` | `requiresAllergyGuidance` JSDoc only. |
| `apps/storefront/src/features/checkout/utils/checkoutModel.js` | `quoteSignature` pass-through (JSDoc + one line). |
| `supabase/migrations/20261130000200_meal_plan_v2_orders.sql` | **New migration.** |
| `supabase/tests/database/017_meal_plan_v2_orders.test.sql` | **New** pgTAP suite (30 assertions). |
| `supabase/tests/database/014_fixed_meal_plans.test.sql` | Two assertions updated on purpose: "unpriced plan cannot publish" and "published plan keeps its price" encoded the pre-v2 rule. |
| `supabase/migrations/README.md`, `docs/DATABASE.md` | Migration entry (chain 25 → 26) and the Cycle 9 database section. |
| `scripts/verify-meal-plans-cycle9.test.js` | **New.** 22 tests. |
| `scripts/verify-meal-plans-cycle3.test.js` | Plan-order tests rewritten for v2 (swaps, calculated price, signature, new loader); the PGlite analytics test is unchanged. |
| `scripts/verify-cycle12-order-engine.test.js` | Meal-plan fixture is now a quote context; calculated price; signature schema checks. |
| `scripts/verify-cycle14-paystack.test.js` | The meal-plan Paystack test now swaps, discounts and proves amount = persisted total. |
| `scripts/verify-cycle11-checkout.test.js`, `scripts/verify-meal-plans-cycle5.test.js` | The meal-plan contract now includes `quoteSignature`. |
| `scripts/verify-meal-plans-cycle7.test.js` | The "no costs in `supabase/functions`" scan allows exactly `mealPlanQuote.js`. |
| `scripts/verify-cycle1.test.js` | Shared-package allowlist includes `packages/validation/src/mealPlanQuote.js`. |
| `docs/MEAL-PLANS-CYCLE9.md` | This report. It is under the git-ignored `docs/` and needs `git add -f`. |

No cart-order code path changed. Cart snapshots, RPC payloads, responses and WhatsApp messages are identical, and the existing cart tests pass unchanged.

## Migrations

`20261130000200_meal_plan_v2_orders.sql` is the only new file, and no existing migration was edited.

- **`public.create_order_atomic(jsonb, jsonb)`** is redefined from its newest version (`20261103000100`).
  - The signature, `security definer`, `search_path`, owner, service-role-only grant and hard-coded `unpaid`/`pending` states are unchanged, so `create_paystack_order_atomic` keeps working.
  - It inserts the six order columns and five item columns. Absent fields default to null or empty.
  - Before writing, it validates:
    - discount = meals total − subtotal;
    - swaps only on meal-plan orders;
    - swap count = swapped lines (and swapped lines need the snapshot);
    - each swap names and differs from the replaced meal;
    - swap allergens ⊆ the customer's declared allergens;
    - array types.
  - The order reference is now drawn after validation, so rejected payloads don't consume reference numbers.
- **`meal_plans_visible_price_required`** is dropped. **`meal_plans.price_kobo`** is commented as DEPRECATED.
- **`private.meal_plan_publish_problem(uuid, bigint, integer, text[])`** is redefined from `20261103000100` with the same signature, so `guard_meal_plan_publication` and `save_meal_plan_schedule` call it unchanged. `p_price_kobo` is ignored. The order of checks is now:
  1. the full schedule;
  2. every scheduled meal priced (the standard price, or the scheduled option's price);
  3. confirmed allergens.

## New or changed error codes

**New `OrderError` codes**

| Code | HTTP | Stage | When |
|---|---|---|---|
| `MEAL_PLAN_NO_SAFE_ALTERNATIVE` | 422 | `meal_plan` | A slot has no safe, confirmed swap. The message names each day, slot and allergen (or "allergen information not confirmed") and gives `DIETITIAN_PHONE`. `details[]` has `{ path, message, dayNumber, mealSlot, reason, allergens }` per slot. |
| `MEAL_PLAN_QUOTE_CHANGED` | 409 | `meal_plan` | The request's `quoteSignature` ≠ the recomputed one. `details[0]` is `{ path: "quoteSignature", message, quote }`, where `quote` is the fresh public quote. |

**Changed behaviour of existing codes**

- `ALLERGY_ACKNOWLEDGEMENT_REQUIRED` (422) is now raised **only** for non-empty "other allergies". Its message no longer names conflicting allergens.
- `MEAL_PLAN_NOT_AVAILABLE` is no longer raised for a missing plan price. In the quote endpoint it is also a per-plan result string.
- `MEAL_PLAN_MEAL_UNAVAILABLE` (409) is also raised for:
  - a scheduled meal or option missing from the quote catalog, or unpriced;
  - an unavailable swapped-in meal.

  In the quote endpoint it is also a per-plan result string.
- `ORDER_CREATION_FAILED` (500) has new stages:
  - `meal_plan_quote` (quote data load failure or missing settings);
  - `meal_plan_safety` (the defensive re-check);
  - `pricing` (a price changed between the two reads).
- `ORDER_VALUE_OUT_OF_RANGE` (422) can now come from the quote engine's overflow.
- `quote-meal-plan` uses the existing `INVALID_REQUEST` (400), `INVALID_JSON` (400), `PAYLOAD_TOO_LARGE` (413), `METHOD_NOT_ALLOWED` (405) and `RATE_LIMITED` (429).

**Database (SQLSTATE `23514` with a named constraint, raised by `create_order_atomic`)**

| Constraint | Message |
|---|---|
| `orders_meal_plan_discount_integrity` | "The meal-plan discount must equal the meals total minus the subtotal." |
| `order_items_substitution_on_plans_only` | "Only meal-plan lines can record a meal swap." |
| `orders_meal_plan_substitution_count_integrity` | "The meal-plan swap count must match the swapped lines." |
| `order_items_substitution_changes_meal` | "A swapped line must name the meal it replaced, and differ from it." |
| `order_items_substitution_allergens_declared` | "A swap can only name allergens the customer declared." |

- `22023`: "Meal-plan pricing flags must be an array." / "Each order item must be an object and swap allergens must be an array."
- Publish guard (`meal_plan_publish_requirements`):
  - new message "Set a price for every meal in this plan before publishing.";
  - removed message "Set a price before publishing this plan."

## Tests and results

| Command | Result |
|---|---|
| `node --test scripts/verify-meal-plans-cycle9.test.js` | **PASS**: 22/22. |
| `npm run lint` (in `npm run verify`) | **PASS** |
| `npm test` (in `npm run verify`) | **PASS**: 381 tests, 0 failures (359 before this cycle). |
| `npm run build` (in `npm run verify`) | **PASS**: storefront and admin. |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing:** the same `meal plans page links to nuede-lean` assertion recorded in the Cycle 6, 7 and 8 reports. This cycle's only storefront change is the `quoteSignature` pass-through in the checkout model, which the prerendered `/meal-plans` page doesn't use. So `npm run verify` as a whole **does not pass**. |
| `npm run db:reset`, `npm run db:test`, `npm run test:security:cycle3` | **NOT RUN**: Docker and the Supabase CLI aren't available in this environment. Still required before release. |
| Deno type-check / `supabase functions serve` of `quote-meal-plan` | **NOT RUN** (no Deno or Supabase CLI). The handler is tested under Node with real `Request` and `Response` objects. |

**What `verify-meal-plans-cycle9.test.js` covers**

- **Dairy customer.**
  - Dairy lunches are swapped: day 1 Chicken Salad Bowl, day 2 Fish Wrap. That is the spread rule.
  - Persisted with swap fields and each line's own price.
  - Meals ₦21,300 − 10% = ₦19,170.
  - The RPC payload carries the swap keys.
  - The response has the breakdown and swaps, and no cost, flag or margin text.
- **Egg customer:** the bowl keeps its Beans option (same-meal swap preferred).
- **No allergies:** the same meals, the discounted total, empty swap fields, count 0.
- **Unresolvable** (dairy + fish with the only safe meal sold out):
  - 422 with "Day 1 lunch (Dairy) and Day 2 lunch (Dairy)", the dietitian number and per-slot details;
  - **nothing persisted**, even with an acknowledgement;
  - the unconfirmed-reason variant.
- **Unconfirmed original:** swapped when any allergen is selected, with empty reason allergens; kept when none is selected. WhatsApp shows "allergens not confirmed".
- **Other allergies:** 422 without the acknowledgement; success with it.
- **Selected-allergen conflicts** need no acknowledgement, and an acknowledgement neither keeps an unsafe meal nor overrides an unresolvable slot.
- **Stale signature → 409** with a fresh quote that holds exactly the public keys:
  - an admin price change;
  - a swap candidate selling out (the fresh quote shows the new swap);
  - a pricing-rule change.

  An unchanged quote orders, and the order charges exactly the quote's subtotal.
- **Margin cases 2–4** (5,000,000 meals, 10% discount, 20% margin):

  | Case | Subtotal | Discount | Applied bps | Flag | Cost total |
  |---|---|---|---|---|---|
  | 2 | 4,750,000 | 250,000 | 500 | `discount_capped_by_margin` | 3,800,000 |
  | 3 | 5,000,000 | 0 | 0 | `below_margin_at_full_price` | 4,200,000 |
  | 4 | 5,000,000 | 0 | 0 | `cost_missing` | null |

  None of this data appears in the response.
- **Defensive check:** three injected bad engine results each give 500 `meal_plan_safety`, with nothing persisted and the cause hidden from the public body:
  - the unsafe originals put back;
  - an unconfirmed meal;
  - an unknown meal.
- **Swaps and the order-time catalog:**
  - a swapped meal that is unavailable at order time → `MEAL_PLAN_MEAL_UNAVAILABLE`;
  - a price changed between reads → 500 `pricing`;
  - an unpriced scheduled meal → `MEAL_PLAN_MEAL_UNAVAILABLE`.
- **Safety property, 600 seeded random menus** (Mulberry32, in the test file only) through `resolveFixedMealPlan` → `validateMealPlanContext` → `buildOrderSnapshot`.
  - The menus mix standard and grouped meals; sold-out, hidden and price-pending meals and options; unconfirmed lists; random slot tags; disabled categories; default options; costs; and discount, margin and minimum-price settings.
  - Every snapshot that would be persisted is checked independently from the raw rows:
    - no selected allergen;
    - every meal confirmed when allergies are selected;
    - every meal available;
    - swap reasons ⊆ allergies;
    - swap count, discount and meals-total consistency.
  - Every rejection is an allowed code, and `MEAL_PLAN_NO_SAFE_ALTERNATIVE` only occurs with selected allergens.
  - The test asserts at least 100 persisted orders, 50 with swaps and 50 unresolvable.
- **Loader:**
  - 7 queries with 0 or 40 extra meals;
  - de-duplicated plan IDs;
  - a hidden-only request reads only plans and schedules;
  - a disabled category is never a swap;
  - missing settings → 500.
- **`toPublicQuote` key test:** it fails if any key other than the allowlist appears at the top level, in schedule entries, in `replaced` or in unresolved entries. The internal result is shown to carry cost and flags, and the public one isn't.
- **`quote-meal-plan`:**
  - a batch with hidden, unknown and sold-out plans;
  - an unpriced-meal plan failing alone;
  - its quote is accepted by checkout at the same price;
  - no cost, flag, margin or minimum-price values in the response, even when costs and margins are set;
  - 8 invalid bodies give 400;
  - invalid JSON gives 400 and an oversized body gives 413;
  - OPTIONS gives 204 with CORS; GET, PUT and DELETE give 405 with CORS;
  - rate limiting uses the `meal_plan_quote` bucket, which passes `consume_rate_limit`'s name check;
  - a failure logs only `{code, stage}` (no allergies) and leaks no internal message;
  - read-only source;
  - config, README, and the single cost-reading module.
- **WhatsApp:** the exact swap block, and an odd discount (749 bps → 1,878,000, shown as 7.48%, since the applied bps is floored). The message stays short.
- **Migration source:** the new file is the latest, has all columns and grants, the constraint drop, the deprecation comment and the new publish message.
- **Contract:** the signature is required for plans and rejected on carts.

**Updated existing tests** (Cycle 3, 11, 12 and 14, and Meal Plans 5 and 7) now assert the v2 behaviour:

- calculated price instead of plan price;
- swaps instead of acknowledgement;
- signature in the contract;
- loader query set;
- Paystack amount = persisted total.

Cart assertions are unchanged.

**SQL: substitute evidence, not a replacement for `db:test`.** A scratch harness (not committed) replays all 26 migrations and `seed.sql` in embedded PostgreSQL (PGlite 0.5.8, which runs PostgreSQL 18.3; the project targets 17), with Supabase stand-ins and a pgTAP stand-in. No migration or seed text was changed.

| Suite | With this migration | Without it (baseline) |
|---|---|---|
| `017_meal_plan_v2_orders` | **30/30** | 8/30 (expected) |
| `014_fixed_meal_plans` (updated) | **101/101** | 99/101; the 2 failures are exactly the two assertions updated on purpose |
| `007_cycle12_secure_order_engine` | **17/17** | 17/17 |
| `008_cycle14_paystack_payments` | **25/25** | 25/25 |
| `016_meal_plan_v2_foundation` | stops at line 34 | stops at line 34 |

- A deliberately broken copy of 017 was reported as a failure, so the harness does detect failures.
- **Possible pre-existing problem in Cycle 6's `016`.** Its `results_eq` "pricing rules default to off" raises `42P22`, "could not determine which collation to use for string comparison". The cause is `information_schema` text columns (collation "C") compared with `values (...)` (default collation). It happens identically with and without this migration, and it reproduces in bare PL/pgSQL using the comparison real pgTAP uses. It may also abort `016` under real Supabase pgTAP. With per-statement continuation, the other 139 assertions pass. I didn't change it (Cycle 6's file); see open question 4.

**Safety invariant.** On the order path it is enforced three times:

1. by the engine;
2. by the defensive re-check;
3. structurally by `create_order_atomic`, where swap allergens must be declared and swap fields consistent.

It is tested by the targeted tests, the injected-bad-result tests and the 600-case property test through the real server resolver.

## Not verified

- `npm run db:reset && npm run db:test && npm run test:security:cycle3` against real local Supabase (no Docker). The pgTAP results above are from the PGlite stand-in only.
- `quote-meal-plan` and the changed functions under Deno or `supabase functions serve`, including Deno's resolution of the relative `packages/` imports from the new function. It is the same pattern the existing functions use, but it wasn't executed.
- The embedded `category:categories(is_enabled)` select against real PostgREST. The fake client ignores column strings.
- Behaviour and performance against the hosted catalog. The quote reads every available meal, every option of loaded meals and every cost row; that is fine for tens of meals but not measured.
- `npm run verify` as a whole, because of the pre-existing `test:seo` failure.
- The storefront (Cycle 10) and admin (Cycle 11) don't use any of this yet.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**.

- **A1**: swap order, via the Cycle 8 engine (same-meal option first, then a slot-tagged meal ranked by same-day use, spread, calories, price). This cycle adds a rule: only meals in an enabled category are swap candidates.
- **A2**: swapped meals are charged at their own price (each line's `unit_base_price_kobo`).
- **A3**: rounding up to the naira, never above the total.
- **A4–A7**: margin definition, discount capped by margin, full price when below margin, and no discount when a cost is missing. All are persisted as flags; none is customer-visible.
- **A8**: the 50% cap is enforced by the database. The server accepts whatever the settings row holds.
- **A9**: "other allergies" keep the acknowledgement; selected allergens never do.
- **A10**: swaps are for allergens only. An unavailable original still makes the plan unorderable (`MEAL_PLAN_MEAL_UNAVAILABLE`).
- **A11**: not touched (no new write path).

## Open questions

1. **Storefront break between Cycles 9 and 10.** Meal-plan checkout can't be built without a `quoteSignature` until Cycle 10 wires the quote. This is consistent with the "ship 9–12 together" rule. Do you want a temporary fallback instead? I'd advise against one: it would let customers pay a price they weren't shown.
2. **Admin publish readiness.** The admin's readiness check (`mealPlanAdminModel.js`) and `mealPlanAdminFormSchema` still require a plan price ("Set a price before publishing this plan."), while the database no longer does. Cycle 11 ("Remove the fixed plan price") should align them. Until then the admin is stricter than the database.
3. **`requiresAllergyGuidance`.** The server now passes `conflicts: []`. The function keeps its `conflicts` argument for the pre-v2 storefront preview. Should Cycle 10 drop the argument entirely once the storefront uses the server quote?
4. **`016` collation error** (above). It is likely pre-existing in Cycle 6's uncommitted test, and the fix is one `collate "default"` per column. Should I fix it in Cycle 12's hardening pass, or now?
5. **Pre-v2 payloads to `create_order_atomic`.** A meal-plan order *without* the pricing snapshot is still accepted, so existing fixtures (`014`, `015`) and the Paystack wrapper keep working. The Edge Function always sends it. Should the database require the snapshot on every new meal-plan order? That would mean updating the older pgTAP fixtures.
6. **Price-change race.** If an admin edits a meal price in the milliseconds between the quote read and the order read, checkout returns a retryable 500. Would you prefer it to return 409 `MEAL_PLAN_QUOTE_CHANGED` with a re-computed quote? That costs a second quote load.
7. **Quote rate limit.** 120 quotes per visitor per 10 minutes is a guess, sized for the plans page plus re-quotes on every allergy change in Cycle 10. Please confirm or adjust.
8. **Carried over from Cycles 6–8:**
   - whether editors can see costs and tag slots;
   - whether "sold out" counts in the gaps view;
   - the margin-hint rounding;
   - "used earlier the same day" vs. the whole day (Cycle 8 question 2);
   - the orderability rules existing twice. `catalog.js` was not refactored to use the domain helper this cycle, to keep cart behaviour untouched; the Cycle 8 parity test still guards them;
   - review of the backfilled slot tags on the hosted database;
   - the pre-existing `test:seo`, `015` and `001` failures;
   - force-adding the `docs/` reports;
   - committing the Cycle 6–9 work (everything is still uncommitted).
