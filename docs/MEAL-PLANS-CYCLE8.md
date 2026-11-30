# Meal Plan v2 — Cycle 8 report: substitution & pricing engine

Date: 30 November 2026. I read the Cycle 6 and Cycle 7 reports before starting. Neither lists a blocker for this cycle, and their open questions are carried forward below.

## What changed

Cycle 8 adds the two core algorithms as pure, deterministic functions in `packages/domain`, plus tests. **Nothing is wired into the app.** No UI, Edge Function or SQL changed, no existing caller behaves differently, and cart orders are untouched.

1. **Catalog shape and helpers (8.1)**, in the new `@nuede/domain/meal-plan-substitution`:
   - JSDoc typedefs `CatalogProduct`, `CatalogVariant`, `MealCatalog` (a `Map<productId, CatalogProduct>`) and `PlanItem`.
   - `mealAllergens(product, variant)` returns the canonical union of the meal's and option's allergens, frozen.
   - `isMealConfirmed(product, variant)` is true only if the meal is confirmed and, when an option is chosen, the option is confirmed too.
   - `isMealOrderable(product, variant)` mirrors `validateOrderContext` in `supabase/functions/_shared/order/catalog.js`:
     - the meal must be available;
     - a standard meal has no option and has a price;
     - a grouped meal needs one of its own options that is available and priced;
     - any other product type is not orderable.

     It is a copy, not an extraction. Moving the rules into the domain package would have meant editing the Edge Function, which this cycle excludes. A parity test runs both implementations on 1,500 random rows and requires identical answers. See open question 1.
   - `mealPriceKobo(product, variant)` returns the standard meal's price or the option's price, and throws when it is missing.
   - `findMealVariant(product, variantId)` is a small shared lookup.
2. **`substitutePlanMeals({ items, catalog, allergies })` (8.2).** It follows the spec step by step:
   - Items are processed by day, then breakfast, lunch, dinner, snack.
   - A meal is kept when there are no allergies, or when it is confirmed and safe.
   - Otherwise the engine looks for another safe, confirmed, orderable option of the same grouped meal: the default option first, then `sortOrder`, then `id`.
   - Failing that, it looks for another meal tagged for the slot. Candidates are ranked by:
     1. not used earlier the same day;
     2. fewest prior uses as a substitute;
     3. closest calories (unknown last);
     4. closest price (unknown last);
     5. `sortOrder`;
     6. `id` (code-unit compare, independent of locale).
   - If nothing qualifies, the slot goes in `unresolved` and keeps its original meal in `items`.
   - Return shape: `{ items, unresolved, substitutionCount, planAllergens }`, deep-frozen.

   Details worth reviewing:
   - **Swap reasons.** A swap forced by an unconfirmed meal has `reasonAllergens: []`. An unresolved slot's `reason` is `'allergen'` when the original meal contains a selected allergen, otherwise `'unconfirmed'`. This matches the Cycle 6 rule that `substitution_allergens` may be empty on a swapped line.
   - **Unresolved slots.** They don't count toward `planAllergens` or toward same-day usage.
   - **Errors.** The engine throws on a scheduled meal or option missing from the catalog, so it can never be reported as allergen-free. It also throws on an unknown allergen key, so it is never silently ignored, and on invalid day numbers or slots.
   - **A10.** Originals are not checked for orderability. Swaps are for allergens only, and the order engine keeps rejecting unavailable meals.
3. **`priceMealPlan({ items, catalog, costs, settings })` (8.3)**, added to the existing `@nuede/domain/meal-plan-pricing` as the Cycle 7 report asked:
   - It implements steps 1–6 of the spec with `BigInt` throughout and returns safe-integer Numbers.
   - It throws on a missing price, a total beyond `Number.MAX_SAFE_INTEGER`, a non-integer cost, or invalid settings: discount 0–10000 bps, margin 0–9999 bps, minimum price ≥ 0 or null.
   - Flags are reported in the fixed order of the exported `MEAL_PLAN_PRICING_FLAGS`, which holds the same four keys as the Cycle 6 database check.
   - **Grouped meals are costed per option** (`variant:<id>`). A meal-level cost row on a grouped meal is ignored. This answers the Cycle 6 question "Cycles 8 and 9 should ignore it". The exported `mealCostKey` encodes this rule.
   - **Preview mode** (`costs = null`) skips the margin floor, adds no `cost_missing` flag, returns `costTotalKobo: null` and sets `marginChecked: false`. The minimum price per meal is still applied, because it is a setting, not cost data. With costs present, `marginChecked` is `true`. See open question 3.
4. **`mealPlanQuoteSignature({ planId, items, subtotalKobo })` (8.4).**
   - It builds the canonical text `v1|<planId>|<day>:<slot>:<productId>:<variantId or ->;…|<subtotalKobo>`, with items sorted by day and slot.
   - It returns the FNV-1a 32-bit hash of the UTF-8 bytes as 8 lowercase hex characters.
   - The UTF-8 encoder is hand-written, because the shared packages have no `TextEncoder` global under ESLint.
   - `mealPlanQuoteText` is exported for tests and diagnostics.
5. **`recommendMealPlan` (8.5), backward compatible.**
   - Plans may carry `resolution: { unresolvedCount, substitutionCount }`. Such a plan is blocked only by unresolved slots, because its conflicts are swapped away.
   - Ranking becomes: not blocked, then goal match, then fewer substitutions, then `sortOrder`.
   - **Only when at least one plan carries `resolution`:**
     - the result gains `allPlansUnresolvable`;
     - each ranked entry gains `unresolvedCount` and `substitutionCount` (`null` for plans without one).

     Without `resolution` the output, including its keys, is exactly what it was. The Cycle 2 test does a `deepEqual` on the empty result, so adding the key unconditionally would have broken it.
   - Plans without `resolution` in a mixed list keep the old conflict rule. `allPlansConflict` is still computed from original-meal conflicts.
6. **Exports (8.6).**
   - `@nuede/domain/meal-plan-substitution` is new.
   - `@nuede/domain/meal-plan-pricing` was extended.
   - Both modules import only `./` siblings and `../../validation/src/mealPlans.js` by relative path, like `mealPlans.js`, so the Edge Functions can import them in Cycle 9.

## Files touched

| File | Change |
|---|---|
| `packages/domain/src/mealPlanSubstitution.js` | **New.** Typedefs, catalog helpers, `substitutePlanMeals`. |
| `packages/domain/src/mealPlanPricing.js` | Added `MEAL_PLAN_PRICING_FLAGS`, `mealCostKey`, `priceMealPlan`, `mealPlanQuoteText`, `mealPlanQuoteSignature`. The Cycle 7 functions are unchanged. |
| `packages/domain/src/mealPlans.js` | `recommendMealPlan` accepts an optional `resolution` (JSDoc updated). |
| `packages/domain/package.json` | Export `./meal-plan-substitution`. |
| `scripts/verify-meal-plans-cycle8.test.js` | **New.** 24 tests. |
| `scripts/verify-cycle1.test.js` | Its shared-package allowlist now includes `mealPlanSubstitution.js`. |
| `docs/MEAL-PLANS-CYCLE8.md` | This report. Like the earlier reports, it is under the git-ignored `docs/` and needs `git add -f`. |

## Migrations

None.

## New or changed error codes

No new `OrderError` codes, and no database errors. The new functions throw plain `TypeError` or `RangeError` for invalid input, a missing meal or price, or an unknown allergen, and `Error` for out-of-range settings or overflow. Cycle 9 should map these to `ORDER_CREATION_FAILED`, `MEAL_PLAN_MEAL_UNAVAILABLE` or `ORDER_VALUE_OUT_OF_RANGE`, as appropriate.

## Tests and results

| Command | Result |
|---|---|
| `node --test scripts/verify-meal-plans-cycle8.test.js` | **PASS**: 24/24. |
| `npm run lint` (in `npm run verify`) | **PASS** |
| `npm test` (in `npm run verify`) | **PASS**: 359 tests, 0 failures (335 before this cycle). This includes the unchanged Cycle 2, 4 and 5 `recommendMealPlan` tests and the Cycle 7 pricing tests. |
| `npm run build` (in `npm run verify`) | **PASS**: storefront and admin. |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing, not caused by this cycle.** It is the same `meal plans page links to nuede-lean` assertion recorded in the Cycle 6 and 7 reports. No storefront caller passes `resolution`, so storefront output is unchanged. I did not re-run it on a clean HEAD this cycle; Cycle 6 did. So `npm run verify` as a whole **does not pass**. |
| `npm run db:reset`, `npm run db:test`, `npm run test:security:cycle3` | **NOT RUN**: Docker isn't installed here (`docker: command not found`). Cycle 8 has no SQL, but these remain required before release for Cycles 6–7. |

What `verify-meal-plans-cycle8.test.js` covers:

- **Safety property.**
  - 2,500 seeded random catalogs, plans and allergy sets, built with a Mulberry32 PRNG that lives in the test file only.
  - The catalogs mix standard and grouped meals, sold-out, hidden and unpriced meals and options, unconfirmed lists and random slot tags.
  - Every item not in `unresolved` is confirmed and contains none of the allergies. Every swap is orderable and slot-tagged.
  - For every unresolved slot, an independent brute-force check confirms that no other option of the same meal and no other tagged meal (with any option) qualifies.
  - The reason and allergens are checked, and so are `substitutionCount` and `planAllergens`.
  - The test asserts that each path (kept, swap, same-meal swap, unresolved, unconfirmed reason) was exercised more than 50 times.
- **Determinism.** 400 cases where shuffled catalog insertion order, item order and allergy order give a deep-equal result.
- **Rules.**
  - No allergies means no change, even for unconfirmed meals.
  - The default option is chosen, otherwise `sortOrder`/`id`, and a meal-level allergen blocks every option.
  - Each ranking key in turn.
  - Same-day repeats are avoided, but a repeat is allowed when it is the only option.
  - Spread over four days gives oats, yam, oats, yam.
  - Untagged and other-slot meals are never used.
  - Unconfirmed originals and options are swapped; unconfirmed candidates are never chosen.
  - Sold-out, hidden and unpriced meals or options are never chosen.
  - Invalid inputs throw.
- **Server parity.** On 1,500 random rows, `isMealOrderable` agrees with the real `validateOrderContext`, including digit-string prices, negative and fractional prices, foreign options and unknown product types.
- **Pricing.**
  - All seven worked examples with the exact numbers ("any" cost is also checked with no costs).
  - Preview mode, `discountBps = 5000` (including 1,234,567 → 617,300 / 4,999 bps), rounding never above the total, and the minimum price capped at the total.
  - Agreement with Cycle 7's `applyMealPlanDiscount`.
  - Missing prices and options throw; meal-total and cost-total overflow throw (and `MAX_SAFE_INTEGER` itself is accepted); invalid settings and costs throw.
  - Per-option costing for grouped meals.
  - A 3,000-case property test: unless a plan is flagged `cost_missing` or `below_margin_at_full_price`, (price − cost) × 10000 ≥ margin × price. Prices are whole naira unless capped, and the minimum price per meal holds.
- **A2.** A swapped meal is priced at its own price.
- **Signature.**
  - The exact canonical text.
  - Agreement with an independent FNV-1a over Node's UTF-8 encoding, which is checked against the published test vector `"a" → e40c292c`. This includes non-ASCII text.
  - Item order doesn't matter.
  - The signature changes with plan, subtotal, meal, option (including option → none), day and slot.
- **`recommendMealPlan`.**
  - The pre-v2 output keys are unchanged without `resolution`.
  - The new ranking, recommendation and entry counts work.
  - `allPlansUnresolvable`, including when there is no orderable plan.
  - Mixed lists, and invalid `resolution` throws.
- **Purity.** The new modules' code (comments stripped) has no `Date`, `Math.random`, `crypto`, `fetch`, storage, `process` or `Deno`. They import nothing from `apps/` or `supabase/`, every exported function has JSDoc, and the package exports exist.

**Mutation check (scratch, not committed).** I broke the engine four ways, one at a time, and restored it afterwards:

- ignored one allergen;
- dropped the orderability check on candidates;
- treated unconfirmed meals as confirmed;
- refused swaps when only one candidate exists.

The safety property test failed for each, along with the targeted rule tests.

**Safety invariant.** This cycle doesn't touch the order path, so there is no order-creation test. The invariant is proven at the engine level by the property test. Cycle 9 must still add the server's defensive re-check and order-path tests.

## Not verified

- `npm run verify` as a whole, because of the pre-existing `test:seo` failure.
- Database commands (no Docker). There is no SQL in this cycle.
- How the engine performs on the real catalog size. The algorithm is O(items × products × options), which is trivial for 14 days × 4 slots and a menu of tens of meals, but it was not measured on production data.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**.

- **A1**: swap preference order, as refined by §8.2.
- **A2**: swapped meals are priced at their own price.
- **A3**: the discounted price is rounded up to the naira and never above the total.
- **A4**: margin = (price − cost) ÷ price, which gives the margin floor `ceil(cost × 10000 / (10000 − margin))`.
- **A5**: the discount is reduced to meet the margin (`discount_capped_by_margin`).
- **A6**: a plan below margin even at full price sells at full price (`below_margin_at_full_price`).
- **A7**: a missing cost means no discount (`cost_missing`).
- **A10**: swaps are for allergens only, and originals' orderability is not changed.

Not used: A8 (the 50% cap is enforced by the database and the admin form, and the engine accepts up to 100%), A9, and A11.

## Open questions

1. **Orderability rules exist twice.** `isMealOrderable` copies `validateOrderContext`, and the parity test keeps the two in step. Should Cycle 9 make `catalog.js` call the domain helper, now that it is changing the order engine anyway?
2. **"Used earlier the same day."** The spec's rule (§8.2) only counts meals placed *earlier* that day. If lunch needs a swap and the best candidate is that day's (safe) dinner, lunch can take it and the day repeats the meal. A1's wording, "not already used that day", could also count later meals that will be kept. I implemented the spec literally. Should kept meals later in the day count too?
3. **Browser preview with a margin rule.** With `costs = null`, the preview shows the full discount (with the minimum price applied) and `marginChecked: false`, so it can be lower than the server's final price. Cycle 10 gets prices from the server quote, so this matters only if the browser ever prices by itself. Is that acceptable?
4. **Unknown allergen keys throw** rather than being ignored. Cycle 9 validates allergies with `allergenListSchema` first, so this should never reach a customer.
5. **Carried over from Cycles 6–7:**
   - whether editors can see costs and tag slots;
   - whether "sold out" counts in the gaps view;
   - the margin-hint rounding;
   - review of the backfilled slot tags on the hosted database;
   - the pre-existing `test:seo`, `015` and `001` failures;
   - force-adding the `docs/` reports;
   - committing the Cycle 6–7 files (everything is still uncommitted in the working tree).
