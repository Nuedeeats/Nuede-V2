# Meal Plan v2 — Cycle 11 report: admin visibility

Date: 30 November 2026. Before starting I read the Cycle 6, 7, 8, 9 and 10 reports. None lists a blocker for this cycle. Cycle 9's open question 2 (the admin still required a plan price while the database no longer did) is resolved here.

> ⚠️ **Do not deploy on its own.** Release Cycles 9–12 together. This cycle's migration also changes the return shape of `list_admin_orders` and the analytics payload; the admin code handles responses from before and after the migration.

## What changed

The client can now see, in the admin dashboard:

- what each plan sells for and whether it meets her margin;
- which allergies each plan can and can't handle;
- exactly which meals were swapped on each order.

Everything is computed in the admin with the shared Cycle 8 engines, using the same catalog rules as the server. No new endpoint was added, and no storefront, Edge Function or order-engine code changed.

### 11.1 Fixed plan price removed

- **Validation.** `mealPlanAdminFormSchema` has no `priceNgn` and no "set a price before showing" rule; a stray `priceNgn` is stripped.
- **Details dialog.** "Plan price (NGN)" is gone. The description now says the price is calculated from the meals' prices and the meal plan pricing settings (Settings → Meal plan pricing).
- **Admin model.**
  - `planToDetailsFormValues`, `detailsFormToRecord` and `normalizePlan` no longer read or write a plan price.
  - `meal_plans.price_kobo` (deprecated, D3) is never written again, and the admin plan query no longer reads it.
- **Publish readiness** (`getPublishReadiness`):
  - "Set a price before publishing this plan." is removed.
  - It is replaced by the Cycle 9 guard's message, "Set a price for every meal in this plan before publishing.", raised when a standard meal or a scheduled option has no price. This counts toward `guardReady`, so "Mark sold out" follows the database exactly.
  - Order of reasons: schedule, meal prices, unorderable meals, unconfirmed allergens.
- **Plan card.** The "Price" fact is gone; the calculated pricing block replaces it.

### 11.2 Pricing preview

- **Loading.** `MealPlansPage` loads the catalog, costs (`useMealCosts`) and pricing settings (`useMealPlanPricingSettings`) once with TanStack Query, and builds one pricing context.
- **Pure model** (in `mealPlanAdminModel.js`):
  - `toAdminMealCatalog`, `mealCostMap` and `pricingSettingsFromRow` mirror `buildMealPlanQuoteContext`:
    - a meal in a disabled category is never a swap;
    - an unreadable cost counts as missing, never zero;
    - invalid settings mean "can't price", never "no rules".
  - `planPricingPreview` returns one of four states: `ready`, `incomplete`, `unpriced` or `settings_unavailable`.
- **Each card** shows, for a customer with no allergies:
  - meals total;
  - discount (amount and %);
  - **customer price**;
  - cost total;
  - margin % at the customer price.

  It is labelled "Cost and margin are visible to admins only."
- **Flag messages** (`mealPlanPricingCopy.js`):
  - `discount_capped_by_margin` → "Discount reduced to Y% on this plan to keep your X% margin."
  - `below_margin_at_full_price` → "Below your minimum margin even at full price. Review meal prices or costs."
  - `cost_missing` → "N meals have no cost price, so this plan gets no discount.", with a "Show meals with no cost price" link to `/menu?gaps=no_cost`. N counts distinct meals or options, not slots.
  - `min_price_floor_applied` → "Raised to your minimum price per meal." This one is information only and doesn't count as needing attention.
- **Margin labels.** A missing cost shows "Unknown (missing cost price)", a ₦0 price shows "None (price is ₦0)", and if costs can't be loaded the card says the price ignores the margin rule.
- **Page summary** (`pricingAttentionSummary`): "2 of 5 plans need attention" or "All 5 plans meet your pricing rules." Incomplete or unpriced plans, and plans with any of the three margin or cost warnings, count as needing attention.
- **Menu page.** It now opens with the "Data gaps → No cost price" filter when linked with `?gaps=no_cost` (only known gap values are accepted).

### 11.3 Allergen coverage

- **Allergy check dialog** (`MealPlanAllergyCheckDialog`), opened per plan from a new "Allergy check" card button or from a matrix cell:
  - the admin ticks allergens and sees the substituted schedule;
  - wording and badges match the storefront: a "Swapped" badge (icon plus text), "Replaces Creamy Chicken · contains dairy", and "Can't be made safe: …";
  - a status line and the full price breakdown after swaps (including warnings) are shown;
  - logic: `planAllergyCheck`.
- **Coverage matrix** (`AllergenCoverageMatrix`, logic `allergenCoverageMatrix`):
  - plans × each single allergen; cells read "✓ no swaps", "N swaps" or "✗ N slots can't be made safe";
  - each cell has a full accessible label, e.g. "Nuede Snack, Groundnuts / peanuts: 1 slot can't be made safe. Open the allergy check.";
  - incomplete plans show "—"; clicking a cell opens the check for that plan and allergen;
  - the note under the table explains unresolved slots and how to fix them.
- All of this logic is pure and lives in `mealPlanAdminModel.js`.

### 11.4 Orders

- **`ordersApi.js`** selects:
  - the six order columns: `meal_plan_meals_total_kobo`, `meal_plan_discount_kobo`, `meal_plan_discount_bps_applied`, `meal_plan_cost_total_kobo`, `meal_plan_pricing_flags`, `meal_plan_substitution_count`;
  - the five item columns: `replaced_product_id`, `replaced_variant_id`, `replaced_product_name`, `replaced_variant_name`, `substitution_allergens`.
- **Order detail.**
  - A swapped line shows a bold, bordered "Swapped from Creamy Chicken · Dairy" (icon plus text) in the day-by-day schedule and in purchased items. A swap forced by unconfirmed allergen information reads "· allergen information not confirmed".
  - The schedule card adds "N meals were swapped for the customer's allergies. Prepare the swapped meals shown below…".
  - A new **Meal plan price** card shows meals total, plan discount (amount and %), subtotal, delivery and total. Under "Internal: never shown to customers" it shows the cost total, margin at the customer price and pricing flags in order wording.
- **Orders list.** An "Allergy swaps" badge appears on meal-plan rows with `meal_plan_substitution_count > 0`, on both desktop and mobile.
- **Legacy orders.** Cart orders and pre-v2 plan orders (null fields) render exactly as before: no price card, no swap lines.

### 11.5 Analytics

- **Migration** (below): `private.meal_plan_sales` gains `meals_total_kobo`, `discount_kobo` and `orders_with_swaps`, and the RPC returns them per plan.
- **Analytics page.**
  - Next to the meal-plan sales table there is a row of figures: **Meal plan discounts given** (with "From ₦X of meals at full price"), paid meal-plan orders, and orders with allergy swaps.
  - The table gains "Discount given" and "Orders with swaps" columns.
  - Sums use BigInt (`mealPlanDiscountSummary`). The figures stay hidden if the database hasn't been migrated yet.

## Files touched

| File | Change |
|---|---|
| `packages/validation/src/mealPlans.js` | `mealPlanAdminFormSchema` without the price; unused money pattern removed. |
| `apps/admin/src/features/meal-plans/utils/mealPlanAdminModel.js` | 11.1 readiness/form changes; new catalog/cost/settings mappers, `planPricingPreview`, `pricingAttentionSummary`, `planAllergyCheck`, `allergenCoverageMatrix`, `allergenName`. |
| `apps/admin/src/features/meal-plans/utils/mealPlanPricingCopy.js` | **New.** Flag → message mapping (plan and order wording), margin labels, Menu filter link. |
| `apps/admin/src/features/meal-plans/components/MealPlanPricingSummary.jsx` | **New.** Card pricing block and the shared `PricingBreakdown`. |
| `apps/admin/src/features/meal-plans/components/AllergenCoverageMatrix.jsx` | **New.** Coverage table. |
| `apps/admin/src/features/meal-plans/components/MealPlanAllergyCheckDialog.jsx` | **New.** Allergy check dialog. |
| `apps/admin/src/features/meal-plans/components/{MealPlanCard,MealPlanDetailsDialog}.jsx` | Price removed; pricing block; "Allergy check" button; new dialog copy. |
| `apps/admin/src/features/meal-plans/api/mealPlansApi.js` | Plan `price_kobo` no longer read; JSDoc. |
| `apps/admin/src/pages/MealPlansPage.jsx` | Loads costs and settings; summary banner, previews, matrix, allergy-check dialog; header copy. |
| `apps/admin/src/pages/MenuPage.jsx` | Initial "Data gaps" filter from `?gaps=`. |
| `apps/admin/src/features/orders/api/ordersApi.js` | New order and item columns. |
| `apps/admin/src/features/orders/utils/orderUtils.js` | `orderItemSwap`, `orderMealPlanPricing`, `hasAllergySwaps`. |
| `apps/admin/src/features/orders/components/{OrderDetailSections,OrdersList}.jsx`, `apps/admin/src/pages/OrderDetailPage.jsx` | Swap lines, swap summary, `MealPlanPricingCard`, badge. |
| `apps/admin/src/features/analytics/{utils/analyticsUtils.js,components/AnalyticsTables.jsx}`, `apps/admin/src/pages/AnalyticsPage.jsx` | `mealPlanDiscountSummary`, `MealPlanDiscountSummary`, new table columns. |
| `supabase/migrations/20261130000300_meal_plan_v2_admin_visibility.sql` | **New migration.** |
| `supabase/tests/database/018_meal_plan_v2_analytics.test.sql` | **New** pgTAP suite (29 assertions). |
| `supabase/migrations/README.md`, `docs/DATABASE.md` | Migration entry (chain 26 → 27) and the Cycle 11 database section. |
| `scripts/verify-meal-plans-cycle11.test.js` | **New.** 17 tests. |
| `scripts/verify-meal-plans-cycle11-browser.mjs` | **New.** Mocked admin browser check (10 steps). |
| `scripts/verify-meal-plans-cycle2.test.js`, `scripts/verify-meal-plans-cycle4.test.js`, `scripts/verify-meal-plans-cycle9.test.js` | Pre-v2 or now-stale assertions updated on purpose (see below). |
| `docs/MEAL-PLANS-CYCLE11.md` | This report. It is under the git-ignored `docs/`, so it needs `git add -f`. |

No storefront, Edge Function, `create_order_atomic`, publish-guard or cart-order code changed.

## Migrations

`20261130000300_meal_plan_v2_admin_visibility.sql` is the only new file; no existing migration was edited. It was generated from the exact text of the newest definitions, with only the additions below, and a test checks that the RPC body before the `meal_plan_sales` block is byte-identical to `20261103000200`.

1. **`private.meal_plan_sales`** (only definition: `20261103000200`): `create or replace view` keeps the five existing columns (names, types, order) and appends:
   - `meals_total_kobo`: sum of `meal_plan_meals_total_kobo`, with pre-v2 orders adding 0;
   - `discount_kobo`;
   - `orders_with_swaps`: count of paid orders with `meal_plan_substitution_count > 0`.

   It remains a private view with all privileges revoked from `public`, `anon` and `authenticated`, read only through the security-definer RPC, as before.
2. **`public.get_admin_sales_analytics(date, date)`** (newest: `20261103000200`): each `meal_plan_sales` entry gains `meals_total_kobo` and `discount_kobo` (kobo text) and `orders_with_swaps`. The active-admin check, Lagos dates, all other payload keys, owner, `security definer` and grants are unchanged.
3. **`public.list_admin_orders(...)`** (newest: `20261103000300`) is dropped and recreated, the same way Cycle 4 did it, because the return type changes. Same arguments, guard, filters, search, ordering, page cap, owner and grants, plus `meal_plan_substitution_count`.
   - **Scope note:** the spec lists "one migration for analytics views", but the Orders list reads from this RPC, so the 11.4 badge can't work without this column. It is in the same single migration.

No cost or margin data is added to any result, and nothing new is readable by `anon`.

## New or changed error codes

None. There are no new `OrderError` codes, database errors or SQLSTATEs.

Admin copy changes:

- the publish reason "Set a price before publishing this plan." is replaced by "Set a price for every meal in this plan before publishing." (same text as the database guard);
- the form error "Set a price before showing this plan." is removed;
- the new pricing-flag messages are listed under 11.2 and 11.4.

## Tests and results

| Command | Result |
|---|---|
| `node --test scripts/verify-meal-plans-cycle11.test.js` | **PASS**: 17/17. |
| `npm run lint` (in `npm run verify`) | **PASS** |
| `npm test` (in `npm run verify`) | **PASS**: 415 tests, 0 failures (398 before this cycle). |
| `npm run build` (in `npm run verify`) | **PASS**: storefront and admin. |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing:** the same `meal plans page links to nuede-lean` assertion recorded in Cycles 6–10. This cycle changed no storefront file. So `npm run verify` as a whole **does not pass**. |
| `node scripts/verify-meal-plans-cycle11-browser.mjs` | **PASS**: 10/10 steps (Microsoft Edge via Playwright, real admin app in Vite, mocked Supabase HTTP). axe on the page, matrix, dialog and order detail: 0 violations. |
| `npm run db:reset`, `npm run db:test` (including the new `018`), `npm run test:security:cycle3` | **NOT RUN**: no Docker or Supabase CLI in this environment. Still required before release. |

### What `verify-meal-plans-cycle11.test.js` covers

- **Form and publish rules.**
  - The schema has no price; a visible plan validates without one; a stray price is stripped.
  - `detailsFormToRecord` writes exactly name, tagline, description and goals.
  - The dialog, card, API and model no longer mention the plan price.
  - Readiness raises the meal-price message for an unpriced standard meal and for an unpriced scheduled option; `guardReady` follows it.
- **Pricing preview, compared with the real server** (`buildMealPlanQuoteContext` → `quoteMealPlan` on the same rows):
  - the same subtotal, cost total and flags in the base case and in each flag case;
  - all four flags map to the exact messages, with the right `needsAttention`;
  - the `cost_missing` link and its distinct-meal count;
  - margin %: 46.5% in the base case; zero cost gives 100%; a ₦0 price gives "None"; a missing cost gives "Unknown"; with costs unavailable the preview has no flags;
  - the incomplete, unpriced and settings-unavailable states;
  - the attention summary text.
- **Allergy check.**
  - The dairy schedule and price equal the server quote, including the A2 price after swaps.
  - Same-meal option first for egg; the unconfirmed-reason wording; unresolved wording.
  - A disabled-category meal is never used; incomplete and missing-meal states.
- **Coverage matrix.**
  - The expected texts and labels per plan and allergen.
  - Every cell agrees with the server's quote for that single allergen.
  - Deterministic: a reversed catalog order and repeated runs give a deep-equal matrix.
- **Orders.**
  - Swap text with an allergen, with an option, unconfirmed, and with an unknown key.
  - Legacy lines return null.
  - The price block, margin, order-context flag wording and digit-string bigint values.
  - Legacy and cart orders return null.
  - `hasAllergySwaps`, including rows from an older RPC.
  - Source checks for the selected columns, the internal label and the badge on both layouts.
- **Boundary.** No storefront file references the admin pricing code or cost and flag columns; the scan is checked to be non-empty. The migration contains no cost reference and no `anon` grant.
- **Analytics.** Exact BigInt sums; hidden before migration; the page wiring.
- **Migration.**
  - It is the newest file; the RPC prefix is unchanged; grants are present.
  - **PGlite run** of the real migration on stand-in tables:
    - existing view columns are unchanged and the three new ones are appended as `bigint`;
    - all privileges and `prosecdef` flags are identical before and after;
    - aggregates are correct, with the unpaid order excluded and the pre-v2 order adding 0;
    - the RPC payload matches exactly, still reconciles with `order_type_sales` and contains no cost or margin text;
    - the admin guard still applies to both functions;
    - `list_admin_orders` returns the swap count and its filters still work.

**Mutation check (scratch, restored).** Each of these was caught by a failing test:

- letting disabled-category meals be swaps;
- computing margin on the meals total instead of the customer price;
- counting every order as "with swaps" in the view.

### Updated existing tests (on purpose)

- **Cycle 2:** "admin plan form requires a price" → "validates plan details without a price".
- **Cycle 4:**
  - readiness no longer lists a plan-price reason;
  - the details form has no price;
  - the "unready plan" case in the recommendation preview is now made unready by an incomplete schedule instead of a missing plan price.
- **Cycle 9:** "the Cycle 9 migration is latest" became "no later migration redefines `create_order_atomic` or the publish guard". That is the property it was protecting, now that Cycle 11 adds a later file.

### Mocked browser evidence

Evidence files are in `coverage/meal-plans-cycle11/`, which is not committed:

- `meal-plans-pricing.png`
- `allergy-check-dairy.png`
- `meal-plans-390.png`
- `order-detail-swaps.png`
- `analytics-discounts.png`
- `results.json`

1. **Meal Plans.**
   - The summary reads "2 of 4 plans need attention".
   - Lean shows ₦27,000 meals, −₦2,700 (10%), ₦24,300 price, ₦13,000 cost and 46.5% margin.
   - Build shows the cost-missing warning; Draft shows "1 of 6 filled".
   - "No price set" appears nowhere, and the details dialog has no price field.
2. **Coverage matrix.** "4 swaps" for Lean × Dairy, "✗ 1 slot can't be made safe" for Snack × Groundnuts, with full accessible names.
3. **Allergy check from the Lean × Dairy cell.**
   - Dairy is pre-ticked; 4 "Swapped" badges; "Replaces Creamy Chicken · contains dairy".
   - Pepper Soup (disabled category) is never used.
   - Price after swaps is ₦26,500 with no discount, because the swapped-in salad has no cost (A7), shown with the warning.
   - The Snack check shows the blocking line.
4. **Layout.** No horizontal scroll at 390 px on Meal Plans or the order detail.
5. **Menu link.** The warning link opens `/menu?gaps=no_cost` with the "No cost price" filter applied.
6. **Orders list.** Exactly one "Allergy swaps" badge.
7. **Order detail.** The swap lines, the summary and the internal price block (48.71% margin, "No pricing flags."). The legacy plan and cart orders show none of the new blocks.
8. **Analytics.** "Meal plan discounts given ₦1,300", "From ₦13,000 of meals at full price", and the new table columns.
9. **Requests.** No write requests and no page errors.

**Safety invariant.** This cycle doesn't touch the order path, so the server still enforces the invariant (Cycle 9). The admin only previews with the same engine; the allergy check and coverage matrix use the server's exact catalog rules and are proven equal to the server quote in tests. Making every swap impossible to miss on the order detail supports the invariant in the kitchen.

## Not verified

- **`018_meal_plan_v2_analytics.test.sql` under real pgTAP**, and `db:reset` / `db:test` / `test:security:cycle3` in general (no Docker). The migration ran in PGlite with stand-ins, not real Supabase. The `018` fixture inserts orders directly and relies on the Cycle 6 table checks and the real `analytics_eligible_sales`, so its numbers are unconfirmed on a real database.
- The real PostgREST response for the new columns, and the bigint representation of `list_admin_orders` and the order select. The code accepts numbers or digit strings.
- Performance of the coverage matrix on the real catalog: 5 plans × 9 allergens = 45 engine runs, recomputed when data changes. It is trivial for tens of meals but was not measured with production data.
- Editors' view. Editors can read costs (Cycle 6 RLS), so they see margins too (Cycle 6 question 1). Not driven in the browser.
- `npm run verify` as a whole, because of the pre-existing `test:seo` failure.
- `scripts/verify-cycle18-browser.mjs` (not part of `npm run verify`) predates Meal Plan v2: it uses the old `resolveFixedMealPlan` shape and doesn't mock `meal_costs` or the pricing settings, so it was already out of date after Cycle 9. Not run and not changed.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**.

- **A1**: swap order, through the shared engine (allergy check and coverage).
- **A2**: the price after swaps is the swapped meals' own prices.
- **A3**: rounding, through `priceMealPlan`.
- **A4**: margin = (price − cost) ÷ price, at the customer price, rounded down.
- **A5–A7**: the capped discount, below-margin and cost-missing messages.
- **A10**: unorderable originals are still reported as publish problems, never "swapped away".
- **A11**: anyone who can read costs and settings sees the previews; editing is unchanged.

Not used: A8, A9.

## Open questions

1. **Margin when costs are missing.** For a cost-missing plan the card shows "Unknown (missing cost price)" rather than a partial margin. Is that right, or would a "margin on costed meals only" figure help?
2. **Attention rule.** The minimum-price floor is treated as information, not "needs attention". Incomplete or unpriced hidden plans do count. Is that the split you want?
3. **Recommendation preview.** The existing admin "Recommendation preview" still uses the pre-v2 conflict rule ("Contains a declared allergen"), while the storefront now recommends using swaps. Aligning it (passing `resolution` from the coverage engine) is a small change. Should Cycle 12 do it?
4. **`meals_total_kobo` for pre-v2 orders** is 0 in analytics, so "From ₦X of meals" covers v2 orders only. Is that acceptable, or should pre-v2 orders be excluded from the paid-orders count in that figure?
5. **Coverage for allergen pairs.** The matrix covers single allergens only, as specified; pairs are checked with the dialog. Is that enough?
6. **Copy needing client approval:**
   - the four flag messages;
   - "N meals were swapped for the customer's allergies. Prepare the swapped meals shown below, not the plan's usual meals.";
   - the coverage note;
   - the details dialog description.
7. **Carried over from Cycles 6–10:**
   - whether editors can see costs (Q1 of Cycle 6) — now also margins;
   - the pre-existing `test:seo`, `015` and `001` failures, and the `016` collation error;
   - database tests not run (no Docker);
   - `verify-cycle18-browser.mjs` being out of date;
   - force-adding the `docs/` reports;
   - committing the Cycle 6–11 work (everything is still uncommitted).
