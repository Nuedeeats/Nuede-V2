# Meal Plan v2 — Cycle 7 report: admin data-entry controls

Date: 30 November 2026. I read the Cycle 6 report before starting. It lists no blocker for this cycle; its open questions are carried forward below.

## What changed

From the admin dashboard, the client can now tag swap slots, enter cost prices and set the meal-plan pricing rules. Nothing customer-facing changed. There is no storefront, Edge Function, pricing/substitution engine, meal-plans admin page or database change, and cart orders are untouched.

1. **Swap slot tags (7.1).**
   - The standard and grouped meal editors have a new "Can be swapped into" checkbox group (Breakfast, Lunch, Dinner, Snack), placed next to the allergen fields. Labels come from `MEAL_SLOTS`, and the help text is the one in the spec.
   - Tags save through the existing product update path as `meal_slots`, in canonical order. Options inherit their meal's slots, so the option editor has no slot field.
   - `productFormSchema` and `groupedProductFormSchema` accept `mealSlots`, validated by a new shared `mealSlotListSchema`: known keys only, no duplicates, default `[]`.
2. **Cost prices (7.2).**
   - Field placement:
     - The standard meal editor has an optional "Cost price (NGN)" field in its price section.
     - Each option (variant) editor has the same field.
     - Grouped meals have no meal-level cost, because they are costed per option. The option list in the grouped editor shows each option's cost and margin, or "No cost price".
   - Costs are read and written only by new functions in `catalogApi.js`: `listMealCosts` and `saveMealCost`.
     - `saveMealCost` inserts, updates or deletes. Clearing the field deletes the row.
     - It sends only the granted columns: `product_id`/`variant_id`/`cost_kobo` on insert, and `cost_kobo` alone on update.
     - `productFields` (the shared product query) gained `meal_slots` only. It has no cost column.
   - A cost is saved after its meal or option (a new one needs its ID first), and only when it changed. A failed cost save leaves the meal saved and shows a toast: "X was saved, but its cost price was not: …".
   - Under the inputs, a live hint reads "Margin at full price: 32%". It uses A4, is rounded **down** to 0.01%, and turns to the warning colour (with "The cost is at or above the price.") when cost ≥ price.
   - Input is non-negative with at most two decimals. It is converted to integer kobo by the existing text-based `parseNairaToKobo`; no float maths.
   - Owners and admins can edit costs. Editors see the value read-only with a note. If costs can't be loaded (for example a permission error), the field is locked and the rest of the meal still saves.
3. **Gaps view (7.3).**
   - A new "Meal plan data" panel on the Menu page shows counts such as "2 meals have no cost price." and "1 meal has no swap slots.", each with a "Show them" button.
   - There is a matching "Data gaps" filter, and "No cost price" / "No swap slots" badges on product rows.
   - Checks apply to available, customer-visible meals only (`status = 'available'`). A grouped meal has a cost gap if any *available* option has no cost. A meal-level cost row on a grouped meal is ignored.
   - If costs can't be loaded, the panel says so and the "No cost price" filter is disabled. The menu itself keeps working.
4. **Meal plan pricing settings (7.4).**
   - A new "Meal plan pricing" panel on the Settings page follows the checkout-settings pattern: query hook, API module, toast, loading and error states, and a read-only mode for editors.
   - Saving is not optimistic: the form resets only to the row the server returns.
   - Fields:
     - discount (%), 0–50;
     - minimum profit margin (%), 0–90, where 0 means off;
     - minimum price per meal (NGN), optional, where empty means off.
   - The three explanatory sentences are the ones in the spec, plus a note that the rules take effect when calculated plan prices go live (Cycles 9–12).
   - A live worked example (for instance "₦50,000 of meals → customer pays ₦43,750 (₦6,250 off)") uses the same A3 rounding Cycle 8 must use. It also mentions the margin and minimum-price rules when they are on.
5. **Shared code.**
   - New `@nuede/validation/meal-plan-pricing` (`packages/validation/src/mealPlanPricing.js`):
     - exact `percentToBasisPoints` / `basisPointsToPercentInput`, which parse the text rather than multiplying a float;
     - the settings form schema;
     - the A8 and margin-range constants.
   - New `@nuede/domain/meal-plan-pricing` (`packages/domain/src/mealPlanPricing.js`):
     - `marginBasisPoints`, `formatBasisPointsPercent` and `fullPriceMarginHint`;
     - `applyMealPlanDiscount`, which is the A3 discount step (step 2 of Cycle 8 §8.3).
   - Cycle 8 should extend this domain module rather than create a second `./meal-plan-pricing` export.

## Files touched

| File | Change |
|---|---|
| `packages/validation/src/mealPlanPricing.js` | **New.** Percent↔bps conversion, settings schema, range constants. |
| `packages/validation/src/mealPlans.js` | `mealSlotListSchema`. |
| `packages/validation/src/catalog.js` | `mealSlots` on standard and grouped schemas; optional `costNgn` on standard and variant schemas. |
| `packages/validation/package.json` | Export `./meal-plan-pricing`. |
| `packages/domain/src/mealPlanPricing.js` | **New.** Margin hint (A4) and discount step (A3). |
| `packages/domain/package.json` | Export `./meal-plan-pricing`. |
| `apps/admin/src/features/catalog/utils/mealCostUtils.js` | **New.** Slot helpers, cost payload builders, cost index, gap checks, margin hint from inputs, role check (A11), error copy. |
| `apps/admin/src/features/catalog/utils/catalogUtils.js` | `meal_slots` in product and grouped records; `mealSlots` and `costNgn` form defaults; `filterProducts` gains the `gaps` filter (existing callers unchanged). |
| `apps/admin/src/features/catalog/api/catalogApi.js` | `meal_slots` in `productFields`; new `listMealCosts` and `saveMealCost`. |
| `apps/admin/src/features/catalog/hooks/useCatalog.js` | `useMealCosts` and `useSaveMealCost`; deleting a meal or option also refreshes costs (cascade). |
| `apps/admin/src/features/catalog/components/MealSlotFields.jsx` | **New.** "Can be swapped into" checkbox group. |
| `apps/admin/src/features/catalog/components/CostPriceField.jsx` | **New.** Cost input with margin hint. |
| `apps/admin/src/features/catalog/components/ProductEditorDialog.jsx` | Slots and cost. |
| `apps/admin/src/features/catalog/components/GroupedProductEditorDialog.jsx` | Slots; per-option cost and margin in the option list. |
| `apps/admin/src/features/catalog/components/VariantEditorDialog.jsx` | Cost. |
| `apps/admin/src/features/catalog/components/ProductFilters.jsx` | "Data gaps" filter. |
| `apps/admin/src/features/catalog/components/ProductList.jsx` | Gap badges. |
| `apps/admin/src/pages/MenuPage.jsx` | Gap counts panel; loads costs separately from products. |
| `apps/admin/src/features/meal-plan-pricing/{api,hooks,utils,components}/…` | **New feature.** API, hook, pure utils and `MealPlanPricingPanel`. |
| `apps/admin/src/pages/SettingsPage.jsx` | Mounts the pricing panel; header copy. |
| `scripts/verify-meal-plans-cycle7.test.js` | **New.** 16 tests. |
| `scripts/verify-cycle1.test.js` | Its allowlist of shared-package files now includes the two new `mealPlanPricing.js` modules. |
| `docs/MEAL-PLANS-CYCLE7.md` | This report. |

Note: like the Cycle 6 report, this file is under `docs/`, which `.gitignore` ignores except for files already tracked, so it needs `git add -f`. The Cycle 6 migration and tests are also still uncommitted in the working tree; Cycle 7 depends on them.

## Migrations

None. Cycle 7 uses only the Cycle 6 schema (`products.meal_slots`, `meal_costs`, `meal_plan_pricing_settings`) and its RLS, column grants and audit triggers.

## New or changed error codes

- No new `OrderError` codes and no new database errors.
- New admin copy for existing database errors:
  - **`meal_costs` writes** (`mealCostErrorMessage`):
    - `meal_costs_grouped_product_forbidden` → "Grouped meals are costed per option…";
    - `23505` → "A cost price already exists… Reload…" (the save also retries an insert race as an update);
    - `23514` → "Enter a cost of zero or more.";
    - `42501` / `PGRST301` → "Only owners and administrators can change cost prices."
  - **Pricing settings** (`mealPlanPricingErrorMessage`):
    - `42501` / `PGRST301` / `PGRST116` → "Only owners and administrators can change meal plan pricing.";
    - `23514` → range message.
  - When the pricing settings can't be read, the panel shows "Your account can't view meal plan pricing."

## Tests and results

| Command | Result |
|---|---|
| `node --test scripts/verify-meal-plans-cycle7.test.js` | **PASS**: 16/16. |
| `npm run lint` (in `npm run verify`) | **PASS** |
| `npm test` (in `npm run verify`) | **PASS**: 335 tests, 0 failures (319 before this cycle). |
| `npm run build` (in `npm run verify`) | **PASS**: storefront and admin. |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing, not caused by this cycle**: the same `meal plans page links to nuede-lean` assertion recorded in the Cycle 6 report. This cycle changed no storefront file. So `npm run verify` as a whole **does not pass**. |
| `npm run db:reset`, `npm run db:test`, `npm run test:security:cycle3` | **NOT RUN**: Docker isn't installed in this environment. Cycle 7 adds no SQL, but these remain required before release (they also cover Cycle 6). |

What `verify-meal-plans-cycle7.test.js` covers:

- **Percent↔bps.** 0, 0.01, 7.5, 12.34 and 50 convert exactly, including 0.29 and 0.57, which are classic float traps. 50.01 (against the 50% cap), 90.01, −1, three decimals and junk are rejected.
- **Naira↔kobo for costs.** Blank becomes null; 0.01, 1234.5 and `Number.MAX_SAFE_INTEGER` kobo convert exactly; one kobo over the safe range is rejected, as are negatives, three decimals and junk. Round trips are exact.
- **Schemas.**
  - `mealSlots` accepts known keys only, rejects duplicates and defaults to `[]`; `costNgn` validates as money.
  - Older callers that omit the new fields still validate.
  - The pricing schema enforces its ranges and rejects unknown keys.
- **Payload builders.**
  - Product and grouped records carry `meal_slots` in canonical order and never a cost.
  - Variant records carry neither a cost nor slots.
  - `meal_costs` insert and update payloads hold exactly the granted columns and one target.
  - The pricing payload is exactly `{ discount_bps, min_margin_bps, min_price_per_meal_kobo }`.
  - **Costs never appear in the product-list query string**, nor in the variant select.
  - `meal_costs` is referenced only by the dedicated cost functions.
  - The pricing API never sends `updated_by`.
  - No storefront or Edge Function file mentions `meal_costs`, `meal_plan_pricing_settings`, `cost_kobo` or `min_margin_bps`.
- **Margin hint.**
  - 32% for an exact case; 33.33% (rounded down) and −33.34% (rounded toward minus infinity).
  - cost = price gives 0% with a warning; price 0 gives no margin with a warning.
  - The no-cost and no-price states work, and invalid input gives no hint.
- **Discount example.** Cycle 8 worked examples 1, 5 and 7 (4,500,000 / 1,142,000 / 5,000,000), plus the cap at the total.
- **Gaps.** Available meals only; per-option costs for grouped meals; the meal-level cost on a grouped meal is ignored; no false gaps when costs couldn't load. The filter composes with the existing filters.
- **Roles and wiring.**
  - Owner and admin may edit costs and pricing; editor may not.
  - Field access states: loading / unavailable / read / edit.
  - Error copy.
  - Editors, Menu and Settings are wired up, the spec's copy is present, and the package exports exist.
- **Existing catalog and settings tests** still pass unchanged (`verify-cycle4/5`, `verify-meal-plans-cycle4`, `verify-delivery-zone-management`, etc.).

**Mocked-browser check (scratch, not committed).** I drove the real admin app (Vite dev server, Microsoft Edge via Playwright) against mocked Supabase HTTP, signed in with the existing QA fixture identity. Every step passed:

- **Settings.**
  - Values load as 10 / 20 / empty.
  - 50.01 shows "Use 50% or less." and sends nothing.
  - The live example updates to ₦43,750.
  - Save sends exactly `{discount_bps:1250, min_margin_bps:2000, min_price_per_meal_kobo:300000}`.
- **Menu.** The gap counts are correct (2 meals with no cost, 1 with no slots), and "Show them" filters to the right meals.
- **Standard editor.**
  - The hint warns at cost ≥ price and shows 38.46% at a cost of ₦4,000 on a ₦6,500 meal.
  - Save sends `meal_slots: ["breakfast","snack"]` on the product (no cost key), then a `meal_costs` insert with the exact payload.
  - Clearing a cost sends a DELETE; saving with an unchanged cost writes nothing to `meal_costs`.
- **Grouped and option editors.**
  - The grouped editor has no meal-level cost field, and the option list shows "Cost ₦1,500 · Margin at full price: 50%" and "No cost price".
  - An option cost inserts `{variant_id, cost_kobo: 200000}`.
- **Editor role.** Pricing inputs and the cost field are disabled, with the owner/admin note.
- **Permission errors.** When `meal_costs` and pricing reads are denied, the Menu still loads, the gap panel explains, the cost field is locked, and Settings shows the "can't view" state.
- **Layout and errors.** No horizontal scroll at 390px, and no page errors.

This check proves UI behaviour and payloads only. It does not prove RLS or the audit triggers.

**Safety invariant.** This cycle doesn't touch the order path, so there is no order-creation test. It only collects the slot tags the Cycle 9 swap logic will need.

## Not verified

- Real RLS and audit behaviour from this UI against local Supabase (no Docker). This covers:
  - owner/admin writes and editor read-only access on `meal_costs` and `meal_plan_pricing_settings`;
  - the audit rows `meal_cost_set`, `meal_cost_changed`, `meal_cost_removed` and `meal_plan_pricing_changed`, and `product_updated` for slot edits.

  These are enforced by the Cycle 6 migration, but only its pgTAP suite tests them. That suite ran in the Cycle 6 PGlite stand-in, never on real Supabase.
- The exact PostgREST error codes a real denied request returns. The UI handles `42501`, `PGRST301` and `PGRST116`.
- `npm run verify` as a whole, because of the pre-existing `test:seo` failure.
- Behaviour against the hosted database.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**.

- **A1**: slot tags exist to support "another meal tagged for the same slot" swaps (help text and gaps view).
- **A3**: the settings example rounds the discounted price up to the whole naira and never above the total.
- **A4**: the margin hint is (price − cost) ÷ price.
- **A5, A7**: the settings copy says the discount is reduced to keep the margin and that plans with missing costs get no discount.
- **A8**: discount input capped at 50%.
- **A11**: owners and admins edit costs and pricing; editors read only. This mirrors `private.can_manage_meal_plan_pricing()`.

Not used by this cycle: A2, A6, A9, A10.

## How to enter your data (for the client)

1. **Swap slots.** Go to **Menu**. In the "Meal plan data" box, click **Show them** next to "meals have no swap slots". For each meal, click **Edit** (or **Manage** for grouped meals). Under **Can be swapped into**, tick every slot where it could safely replace another meal, then save. Leave all slots empty for meals that should never be used as replacements. Some slots were pre-filled from your current plan schedules; please check them.
2. **Cost prices.** Click **Show them** next to "meals have no cost price".
   - For a standard meal, click **Edit**, enter **Cost price (NGN)** and save. The hint shows your margin at full price and turns amber if the cost is at or above the price.
   - For a grouped meal, click **Manage**, then **Edit** on each option and enter its cost there.
   - To remove a cost, clear the field and save.
3. **Pricing rules.** Go to **Settings → Meal plan pricing**. Set the discount (0–50%), the minimum profit margin (0–90%, where 0 means off) and, optionally, a minimum price per meal, then click **Save meal plan pricing**. The example under the fields shows the effect on ₦50,000 of meals. Customers won't see calculated plan prices until the later release.
4. Only owners and administrators can change cost prices and pricing rules. Editors can see them and can tag swap slots.

## Open questions

1. **Editors and swap slots.** Editors can tag swap slots, because slots save with the meal and editors can edit meals, but they cannot change costs or pricing. Is that the split you want? (Cycle 6 question 1, whether editors should even *see* costs, is still open.)
2. **Gaps scope.** The spec limits the gap counts to available meals. Sold-out meals in a plan still need a cost and slots once they come back. Should "sold out" count too?
3. **Margin-hint rounding.** The hint rounds down to 0.01%, so it never overstates the margin. Is two decimals right, or would you prefer whole percentages?
4. **Cost on price-pending meals.** A cost can be saved before a price exists; the hint just waits for the price. Is that acceptable?
5. **Carried over from Cycle 6:**
   - review of the backfilled slot tags on the hosted database;
   - what happens to a meal-level cost when a meal changes type (Cycles 8 and 9 should ignore it, and the gaps view already does);
   - the pre-existing `test:seo`, `015` and `001` failures;
   - force-adding `docs/` reports to git;
   - committing the Cycle 6 files.
