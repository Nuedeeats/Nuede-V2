# Meal Plan v2 — Cycle 12 report: hardening, documentation & release

Date: 30 November 2026. Before starting I read the Cycle 6–11 reports. None lists a blocker for this cycle. The carried-over items that touch hardening are handled below: the `016` collation error, the out-of-date `verify-cycle18-browser.mjs`, the `test:seo` failure, and the database tests that have never run.

## Release status

> **Code-complete, but not ready to release yet. Blocked by:**
> 1. **Database tests on real Supabase.** `npm run db:reset`, `npm run db:test` (including pgTAP `016`–`018`) and `npm run test:security:cycle3` have **never** run in any v2 cycle. There is no Docker here. They must pass on a machine with local Supabase before release.
> 2. **The client's data-readiness checklist** ([MEAL-PLAN-V2-CLIENT-CHECKLIST.md](MEAL-PLAN-V2-CLIENT-CHECKLIST.md)): slot tags, cost prices, pricing rules, cleared warnings, coverage decisions, copy approval and A1–A11 confirmation.
> 3. **Committing Cycles 6–12** (all still uncommitted), then the [deployment runbook](DEPLOYMENT.md#meal-plan-v2-allergen-swaps-calculated-prices-margin-protection) and its post-deploy smoke test.
>
> Everything that could run here passes, including `npm run verify` as a whole.

## What changed

Cycle 12 adds checks, documentation and three defect fixes. There are no new features, no migration and no change to the order path or to cart orders.

### 12.1 End-to-end mocked browser journey

**`scripts/verify-meal-plans-v2-browser.mjs`** (npm script `test:browser:meal-plans-v2`) follows the Cycle 18 fixture approach:
- the **real** admin and storefront apps run in Vite against mocked Supabase HTTP;
- each commerce endpoint is answered by the **real** server code on the current fixture rows: `quoteMealPlans`, `createWhatsappOrder`/`createPaystackCheckout` → `createAuthoritativeOrder` → `resolveFixedMealPlan`;
- so the admin's edits change what the server quotes and charges.

Only persistence, Paystack and WhatsApp are fakes. All 7 checks pass:

1. **Admin setup.**
   - Settings → Meal plan pricing: 10% discount and 20% margin, saved as exactly `{discount_bps:1000, min_margin_bps:2000, min_price_per_meal_kobo:null}`.
   - Menu → Chicken Salad Bowl: tick "Lunch" and enter cost ₦3,000. The product PATCH carries `meal_slots:["lunch"]` and no cost key; then a `meal_costs` insert follows.
   - Before this, the untagged salad was provably never a swap.
2. **Dairy customer, WhatsApp.**
   - The list shows ₦29,250 with ₦32,500 struck through.
   - Ticking Dairy gives 2 "Swapped" badges, "Replaces Creamy Chicken · contains dairy", "Meal plan discount (10%)" and ₦27,900. Checkout shows ₦1,500 × 2 days and ₦30,900.
   - The persisted order: subtotal ₦27,900, meals total ₦31,000, discount ₦3,100, 1000 bps, 2 swaps.
   - The WhatsApp message has "Meal swaps for your allergies", both "(swapped from … – dairy)" lines, Meals total, Meal plan discount (10%), Plan price and Delivery fee, and nothing about cost, margin or flags.
3. **Paystack.** The amount initialised is 3,090,000 kobo: the discounted plan plus delivery × 2 days. It equals the order total and the payment attempt amount.
4. **Unresolvable combination** (dairy + sesame + fish + eggs + soy).
   - A blocking alert names Day 1 lunch and gives the dietitian's tel link; checkout is disabled; no horizontal scroll at 390 px.
   - A crafted request that bypasses the UI gets 422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE` (with the dietitian's number), and nothing is persisted.
5. **Price change mid-journey.**
   - The customer is on checkout with ₦30,900. The admin raises the salad to ₦13,000 in the Menu editor.
   - Submitting gives the 409 panel: "The plan price is now ₦29,700 (it was ₦27,900)". Submit is disabled, and nothing is persisted.
   - After "Confirm the updated plan" the order is created with the fresh signature.
6. **Admin order.**
   - The order detail shows "2 meals were swapped…", "Swapped from Creamy Chicken · Dairy" and "Swapped from Oat Bowl · Dairy".
   - The Meal plan price card shows ₦31,000, −₦3,100 (10%), ₦27,900 and ₦30,900, plus "Internal: never shown to customers".
   - No horizontal scroll at 390 px.
7. **No leaks.** Every response served to the storefront (the check requires more than 10 captured) and its `localStorage` contain no cost, margin or flag field names or values. The storefront never requested `meal_costs` or `meal_plan_pricing_settings`.

axe (WCAG 2.1 A/AA) on the plan page and the order detail: 0 violations. Evidence (not committed) is in `coverage/meal-plans-v2/`: screenshots, `whatsapp-message.txt` and `browser-results.json`.

### 12.2 Security review

- **Cost-boundary build gate.** The new `scripts/storefront-cost-boundary.mjs` scans storefront source (`apps/storefront/src`) and build output (`apps/storefront/dist`, including the prerendered catalog JSON) for `meal_costs`, `cost_kobo`, `min_margin_bps` and `meal_plan_pricing_flags`.
  - It runs at the end of `scripts/build-storefront.mjs`, so **the storefront build fails** on a leak, and in `scripts/verify-cycle18-secrets.mjs` (`npm run test:secrets`).
  - A missing directory is a failed scan, not a clean one.
  - Current result: 156 files, clean.
- **Database boundary on the real migration chain.** The new `scripts/pglite-supabase-chain.mjs` replays all 27 real migrations plus `seed.sql` in PGlite, with stand-ins only for the Supabase roles, `auth.users`/`auth.uid()`, the storage tables and the Realtime publication. `verify-meal-plans-cycle12.test.js` then proves:
  - `anon` gets 42501 for:
    - select, insert, update and delete on `meal_costs`;
    - select and update on `meal_plan_pricing_settings`;
    - every new `orders` pricing column and `order_items` swap column;
    - `private.meal_plan_sales`;
    - `get_admin_sales_analytics`, `list_admin_orders` and `create_order_atomic`.
  - A catalog-wide check finds **no guest-readable column** in `public` whose name mentions cost, margin, pricing flags or minimum price, and **no guest-executable function** named for cost, margin, pricing, admin or order creation. Positive controls confirm guests do read `products.meal_slots` and `product_variants.allergens_confirmed`.
  - A signed-in non-admin gets 0 rows from both cost tables, while an active owner reads them (positive control).
  - Neither cost table, `orders` nor `order_items` is in the Realtime publication.
  - The real quote loader runs over SQL against the seeded schema (one seeded plan scheduled and published).
- **`test:security:cycle3`** (real local Supabase) gains six `anon` denials: `meal_costs` (two), pricing settings (read and update), v2 order columns and v2 swap columns. **NOT RUN** (no Docker).
- **Public responses.** On a fixture where the 20% margin really caps the 10% discount (`discount_capped_by_margin`, costs present, one swap):
  - the full HTTP responses of `quote-meal-plan`, `create-whatsapp-order` (including the message and the wa.me URL) and `initialize-paystack` contain no cost, margin, flag or minimum-price data;
  - the Paystack provider amount equals the discounted subtotal plus delivery.
- **`quote-meal-plan` confirmed hardened:**
  - the rate limit runs before any body read or work (429, quote function not called);
  - a 9 KiB body returns 413;
  - unknown keys (`costs`, `minMarginBps`), 11 plan IDs and an unknown allergen each return 400;
  - a failure logs only `{code, stage}`, with no allergies, IDs or internal message, and the response hides the cause;
  - the source has no informational logging.
- **Safety property at ≥ 10,000 cases**, run once with the new `NUEDE_SAFETY_CASES=10000` override (defaults unchanged):
  - **Cycle 8 engine: PASS**, 10,000 random catalogs in 265 ms. Paths: kept 48,733, swaps 14,343, same-meal swaps 1,000, unresolved 10,017, unconfirmed reason 3,653.
  - **Cycle 9 server resolver → snapshot: PASS**, 10,000 random menus in 699 ms. Outcomes: persisted 4,294 (2,454 with swaps), no safe alternative 3,393, unavailable 2,313.
  - Every persisted snapshot was independently re-checked against the raw rows.

### 12.3 Performance

`node scripts/measure-meal-plan-quote.mjs` runs the real quote path over SQL on the replayed chain and seed (the five plans scheduled and published by the script).

| Case | Result |
|---|---|
| Cold | 7.73 ms |
| Warm, one plan | 3.69 ms median (dairy: 3.56 ms) |
| 5-plan batch | 3.68 ms median (dairy: 3.60 ms) |

- Always 7 queries, whatever the batch size.
- `EXPLAIN`: index scans everywhere except the intended full read of `meal_costs`.
- The loader is not slow, so **no query, column list or index was changed** and there is no migration.
- Figures and limits are in [PERFORMANCE.md](PERFORMANCE.md). They are in-process: no network, PostgREST, Deno or hosted database, and the seed has only 4 available meals.

### 12.4 and 12.5 Documentation

- **[FEATURES.md](FEATURES.md):** numbered requirements MP2-1 to MP2-16 (allergen substitution, dynamic pricing, discount, margin protection, admin controls).
- **[FEATURE-MATRIX.md](FEATURE-MATRIX.md):** an MP2 table (location and evidence).
- **[TRACEABILITY.md](TRACEABILITY.md):** each MP2 requirement mapped to the Node and browser tests.
- **[ARCHITECTURE.md](ARCHITECTURE.md):** the shared domain engine and the browser preview → server quote → checkout recompute flow, with a diagram.
- **[DATABASE.md](DATABASE.md):** the final state of every v2 table, column, function and privilege, plus the Cycle 12 evidence.
- **[DEPLOYMENT.md](DEPLOYMENT.md):** a Meal Plan v2 section covering:
  - migration order;
  - deploying `quote-meal-plan`;
  - redeploys, worked out from actual imports: `create-whatsapp-order` and `initialize-paystack` required; `verify-paystack-payment` and `paystack-webhook` recommended, since they bundle the changed `rateLimit.js`/`requestBody.js` but behave the same;
  - the build gate;
  - a 7-step smoke test;
  - rollback (additive migrations; 0%/0% neutralises the pricing rules; swaps stay on; no mixed pre-v2/v2 rollback).
  - It also flags that the runbook's `create-order` function doesn't exist and its "15-migration chain" is now 27.
- **[SECURITY.md](SECURITY.md):** a Meal Plan v2 boundary section.
- **README:** one line pointing to the cycles document and the reports.
- **New [MEAL-PLAN-V2-CLIENT-CHECKLIST.md](MEAL-PLAN-V2-CLIENT-CHECKLIST.md)** (plain language): tag slots and review the backfilled tags; costs for every meal and option; the three pricing rules; clear the Meal Plans warnings; decide each ✗ coverage cell; approve the customer copy (listed verbatim); confirm A1–A11.

### Defects fixed (found by this cycle's checks)

1. **Accessibility (from Cycle 10).**
   - In `CheckoutReview.jsx`, the meal-plan "delivered each day" note was a `<p>` directly inside the price `<dl>`. Cycle 18's axe run flagged it (serious, `definition-list`).
   - It is now a second `<dd>` of "Delivery", with the same text and layout.
2. **`scripts/verify-cycle18-browser.mjs` out of date** (Cycle 11 report). The suite now covers v2:
   - its quote mock and order engine use the real `buildMealPlanQuoteContext`/`quoteMealPlans`;
   - it mocks the admin-only cost and pricing reads;
   - the admin check expects the v2 publish reason;
   - the meal-plan journeys assert v2 behaviour:
     - a plan that can't be made safe for eggs is blocked with the dietitian's number, instead of the old acknowledge-and-order;
     - the safe plan is ordered at its calculated price, with `quoteSignature` in the contract and no acknowledgement;
     - Paystack charges the calculated price plus delivery;
     - the "no safe plan" recommendation heading is checked.
   - Cart journeys are unchanged.
3. **`016` pgTAP collation error** (Cycle 9, question 4).
   - I reproduced the `42P22` error in PGlite with a cursor and record comparison like pgTAP's `results_eq`, then fixed it in the test with `collate "default"` on the two `information_schema` columns. That is a test file, not a migration.
   - Not yet run under real pgTAP.
4. **`test:seo` brought in line with v2 and the quiz-first page** (`scripts/verify-cycle19-generated.mjs`):
   - **Plan pages.** The script required `"priceCurrency":"NGN"`, but Cycle 10 deliberately removed the fixed Offer price. It now asserts that no Offer price is published.
   - **Plan links (agreed with you after the first report).** It no longer requires `/meal-plans` to link each plan in its prerendered HTML. The page is quiz-first and shows the plan list only after the quiz is answered or skipped, so plans are discovered through the sitemap. The script still checks that every sitemap plan has an indexable page with Product data, an h1 and the day-by-day menu.
   - This failure was recorded in every cycle since Cycle 6. `npm run verify` now passes as a whole.

## Files touched

| File | Change |
|---|---|
| `scripts/verify-meal-plans-v2-browser.mjs` | **New.** 12.1 end-to-end journey (7 checks). |
| `scripts/pglite-supabase-chain.mjs` | **New.** Replays the real migration chain and seed in PGlite; `queryAs(role)` probes; a read-only SQL stand-in for the loader's supabase-js calls. Local test helper only. |
| `scripts/storefront-cost-boundary.mjs` | **New.** Cost/margin name scan for storefront source and output. |
| `scripts/verify-meal-plans-cycle12.test.js` | **New.** 13 tests (database boundary, response scans, quote hardening, scan). |
| `scripts/measure-meal-plan-quote.mjs` | **New.** 12.3 latency and `EXPLAIN`. |
| `scripts/build-storefront.mjs` | Fails the build on a cost-boundary violation. |
| `scripts/verify-cycle18-secrets.mjs` | Adds the cost-boundary scan to `test:secrets`. |
| `scripts/verify-cycle3-security.mjs` | Six v2 `anon` denials (real Supabase only). |
| `scripts/verify-meal-plans-cycle8.test.js`, `scripts/verify-meal-plans-cycle9.test.js` | `NUEDE_SAFETY_CASES` override and an outcome log when it is set; defaults unchanged. |
| `scripts/verify-cycle18-browser.mjs` | Updated to v2 (above). |
| `scripts/verify-cycle19-generated.mjs` | Plan pages must not publish an Offer price. |
| `apps/storefront/src/features/checkout/components/CheckoutReview.jsx` | `<dl>` accessibility fix. |
| `supabase/tests/database/016_meal_plan_v2_foundation.test.sql` | Collation fix in one assertion. |
| `package.json` | `test:browser:meal-plans-v2`. |
| `docs/FEATURES.md`, `docs/FEATURE-MATRIX.md`, `docs/TRACEABILITY.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/DEPLOYMENT.md`, `docs/PERFORMANCE.md`, `docs/SECURITY.md`, `README.md` | 12.4 documentation. |
| `docs/MEAL-PLAN-V2-CLIENT-CHECKLIST.md` | **New.** 12.5. Like the reports, a new file under git-ignored `docs/`, so it needs `git add -f`. |
| `docs/MEAL-PLANS-CYCLE12.md` | This report (also needs `git add -f`). |

No Edge Function, migration, `create_order_atomic`, publish guard, domain engine or cart-order code changed.

## Migrations

None. The performance review found every loader query index-backed, apart from the intended full read of `meal_costs`.

## New or changed error codes

None. No new `OrderError`, SQLSTATE or customer-facing error copy. The new build and scan failure message, "Cost or margin data reached the storefront (Meal Plan v2 boundary)", is developer-facing.

## Tests and results

| Command | Result |
|---|---|
| `npm run lint` (in `verify`) | **PASS** |
| `npm test` (in `verify`) | **PASS**: 428 tests, 0 failures (415 before; +13 from Cycle 12). |
| `npm run build` (in `verify`) | **PASS**: storefront and admin. The storefront build ran the new gate: 156 files clean. |
| `npm run test:seo` (last step of `verify`) | **PASS** after the agreed relaxation (above). So **`npm run verify` passes as a whole** (rerun after the change: lint, 428 tests, both builds with the cost gate, SEO). |
| `npm run test:secrets` | **PASS**: 522 tracked/built files; cost boundary 156 files clean. |
| `npm run test:browser:meal-plans-v2` | **PASS**: 7/7, axe 0 violations (Microsoft Edge via Playwright). |
| `npm run test:browser:cycle18` | **PASS**: 130 UI checks, all five purchase journeys, five widths, axe and overflow clean. Before this cycle's update it failed at the admin meal-plans step, and on the first updated run axe found the `<dl>` defect. |
| `NUEDE_SAFETY_CASES=10000 node --test --test-name-pattern="safety property" scripts/verify-meal-plans-cycle8.test.js scripts/verify-meal-plans-cycle9.test.js` | **PASS** (one-off run; counts above). |
| `node scripts/measure-meal-plan-quote.mjs` | Completed (figures above). |
| `npm run db:reset` | **NOT RUN, cannot run here**: `LegacyLocalDbRunningError` (no Docker or Podman installed). |
| `npm run db:test` | **NOT RUN, cannot run here**: `ECONNREFUSED 127.0.0.1:54322` ("Make sure Docker is running"). |
| `npm run test:security:cycle3` | **NOT RUN, cannot run here**: "Local Supabase is not running". |

## Not verified

- Everything that needs real Supabase:
  - pgTAP `016`–`018`, including the `016` collation fix and the `015` fixture issue noted in Cycle 6;
  - the extended Cycle 3 security suite;
  - the real PostgREST responses and error codes.

  The PGlite chain replay is strong local evidence, but it is not Supabase: there is no PostgREST, GoTrue or real pgTAP, and the role and storage objects are stand-ins.
- Deno type-checking or `supabase functions serve` of any function, and the hosted deploy and smoke test.
- Quote latency on the hosted stack, and on a production-sized menu.
- Real Paystack test-mode payment and real WhatsApp handoff (both faked in the browser checks).
- Screen readers, Safari, Firefox and physical devices.
- The admin editor role in the browser (editors can read costs and margins; Cycle 6, question 1).

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**. The checklist asks the client to confirm or change each one.

- **A1–A3**: swap order, swapped meals at their own price, and naira rounding. The journey's numbers depend on all three: the salad replaces Creamy Chicken, ₦31,000 − 10% = ₦27,900, and after the price change ₦33,000 → ₦29,700.
- **A4–A7**: the margin definition and the cap, below-margin and missing-cost rules. The response scan uses a capped discount, and step 1 shows the untagged and uncosted salad can't be used.
- **A9**: "other allergies" keep the acknowledgement. The Cycle 18 journey asserts no acknowledgement for selected allergens.
- **A10**: unavailable originals still block a plan (the Cycle 9 property outcomes).
- **A11**: owner and admin edit costs and rules (journey step 1 as owner; the chain test's owner and non-admin controls).
- **A8**: the 50% cap, documented in the checklist and enforced by the database (unchanged).

## Open questions

1. ~~`test:seo` plan links.~~ **Resolved:** you chose to relax the check and rely on the sitemap for plan discovery (see defect 4).
2. **Admin "Recommendation preview"** still uses the pre-v2 conflict rule (Cycle 11, question 3), so it can disagree with what customers are recommended. Aligning it is small but changes admin behaviour. Should it be done before release?
3. **Plan-page SEO price** (Cycle 10, question 2): plans publish no Offer price. Should the build prerender a no-allergy quote price?
4. **`requiresAllergyGuidance`'s unused `conflicts` argument** (Cycles 9 and 10) is left as is. It is a refactor, not a defect.
5. **Runbook clean-up.** The pre-existing "Edge Functions and Paystack" list names a non-existent `create-order` function, and "Confirm the complete 15-migration chain" is stale. I flagged both in the v2 section rather than rewriting the older text. Should I correct them in place?
6. **Carried over from Cycles 6–11:**
   - whether editors can see costs and margins;
   - "sold out" in the gaps view;
   - the margin-hint rounding;
   - same-day reuse (Cycle 8, question 2);
   - the duplicated orderability rules;
   - review of the backfilled slot tags on the hosted database;
   - the pre-v2 snapshot requirement (Cycle 9, question 5);
   - the 500 vs 409 price-change race (Cycle 9, question 6);
   - the quote rate limit;
   - the copy approvals;
   - the `015`/`001` pgTAP items;
   - force-adding the `docs/` reports and committing Cycles 6–12.
