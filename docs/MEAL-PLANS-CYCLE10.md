# Meal Plan v2 — Cycle 10 report: storefront customer experience

Date: 30 November 2026. Before starting I read the Cycle 6, 7, 8 and 9 reports. None lists a blocker for this cycle. Cycle 9's open question 1 (storefront meal-plan checkout can't be built without a `quoteSignature`) is what this cycle resolves.

> ⚠️ **Still do not deploy on its own.** Release Cycles 9–12 together. After this cycle the storefront and the server agree. The admin still requires a fixed plan price to publish (Cycle 9, open question 2) until Cycle 11.

## What changed

Customers now see their personalised plan, with allergen swaps clearly marked. They see a blocking alert, with the dietitian's number, when a slot can't be made safe. They also see a transparent price breakdown. The browser previews swaps instantly; the server quote (`quote-meal-plan`) and checkout decide, and the server wins whenever the two differ. The browser never prices a plan by itself, because it has no pricing rules or costs.

### 10.1 Data

- **Menu query and model.** The public menu query now reads `meal_slots`. It already read `allergens_confirmed` for meals and options. `normalizeMenuProduct` adds `mealSlots`: known keys only, in canonical order.
- **`features/meal-plans/utils/mealPlanCatalog.js`** (new):
  - `toCatalogProduct` and `buildMealCatalog` map the cached menu to the Cycle 8 `CatalogProduct` / `MealCatalog`. They keep raw statuses, and for a grouped meal the price and calories are per option.
  - `previewPlanSubstitution` runs the shared `substitutePlanMeals`. It returns null when a scheduled meal isn't on the public menu.
  - `resolutionSummary` produces the `{ unresolvedCount, substitutionCount }` that `recommendMealPlan` needs.
- **`api/mealPlanQuoteApi.js`** (new) calls `quote-meal-plan` through the Supabase Functions client, like `checkoutApi.js`.
  - Its transport-independent part is `utils/mealPlanQuoteRequest.js`, so Node tests can run it without Vite's `import.meta.env`.
  - It sends only `{ mealPlanIds, allergies }`, validated with the Cycle 9 schema, in batches of up to 10.
  - Rate limiting and failures become `MealPlanQuoteError`.
- **`utils/mealPlanQuoteModel.js`** (new):
  - `parsePublicQuote` / `normalizeQuoteResponse` validate every quote and copy **only** the public keys.
    - Kobo must be safe integers, bps must be 0–10000, the signature must be 8 hex characters, and allergens and slots must be known.
    - Meals total − discount must equal the plan price; otherwise the quote is treated as an error and never shown.
    - Each per-plan error is kept as its code.
  - It also builds the price card model, the personalised plan, the unresolved-slot copy, quote diffs and the "changed meals" lines.
- **`hooks/useMealPlanQuotes.js`** (new) is a TanStack Query hook:
  - the key is the plan IDs plus the allergies, both sorted;
  - allergy changes are debounced by 300 ms;
  - `placeholderData: keepPreviousData` keeps the previous data visible;
  - `retry: 1`;
  - `refetchOnWindowFocus: true`;
  - `isCurrent` says whether the data was quoted for exactly the current allergies.
- **`api/mockMealPlanQuote.js`** (new) follows the `mockCheckout.js` pattern.
  - It is a deterministic stand-in that returns the public response shape using the shared engines in preview mode: no costs and the margin rule off.
  - It is used by tests. As before, the app itself still needs a backend to load plans at all.

### 10.2 Plans list

- **One batch quote.** The page makes one batch quote with no allergies for all visible plans.
- **Price display (`PlanListPrice`).**
  - It shows the plan price; when there is a discount, it also shows the meals total struck through and "Save ₦X".
  - It shows a skeleton while loading.
  - If the quote fails it shows "Price unavailable" with a Retry button, and never the old price.
- **All reads of `plan.priceKobo` are removed**, along with `price_kobo` in the public plan query and `normalizeMealPlanRow`.
- **Plan orderability.** `hydrateMealPlan` no longer requires a price for a plan to be orderable.
- **SEO.** `mealPlanSchema` no longer publishes an Offer price. `isIndexableMealPlan` and the build's plan filter no longer require a price (see open question 2).

### 10.3 Quiz and recommendation

- **Local preview feeds the recommendation.** The page runs `substitutePlanMeals` locally for every plan and the customer's allergies. It passes each `resolution` into `recommendMealPlan` through `recommendForAnswers(plans, answers, resolutions)`. With no allergies or no preview, the behaviour is unchanged.
- **Copy.**
  - The reason line reads "Adjusted for your allergies (N meals swapped)".
  - Cards show the same text, or "We can't make every meal in this plan safe for your allergies."
  - With previews, the dietitian guidance is driven by `allPlansUnresolvable` (`needsDietitian`).
- **Recommended plan price.** It is shown only when the plan needs no swaps; otherwise the card says the price after swaps is on the plan page (the list price is the no-allergy quote).

### 10.4 Plan detail page

- **Preview, then server quote.** The local preview shows immediately. The server quote for the current allergies replaces it as soon as it arrives; if they differ, the server wins. While a newer quote loads, the price card dims and says "Updating the price for your allergies…".
- **Schedule (`PlanSchedule`).**
  - A swapped meal shows the new meal, a text "Swapped" badge (icon plus text, not colour alone) and "Replaces Creamy Chicken · contains dairy". An unconfirmed reason reads "allergen information not confirmed".
  - An unresolved slot is outlined and labelled "Can't be made safe: contains …".
- **Unresolved slots.**
  - A blocking `role="alert"` sits at the top of the order panel, for example "We can't make Day 1 lunch safe for a dairy allergy. Please speak to our dietitian on +234 907 601 0745" (tel link).
  - "Continue to checkout" is disabled, and the reason is shown next to it (linked with `aria-describedby`).
  - The button is also disabled, with a reason, while the server quote is loading or has failed.
- **Allergens section.** It shows the plan's allergens after swaps, with "Your selected allergens (Dairy) have been removed." When slots are unresolved, it says that some meals can't be made safe. Average nutrition also uses the swapped meals.
- **Price card (`PlanPriceCard`).**
  - Lines: Meals total; Meal plan discount (−₦X, Y%), hidden at 0; **Plan price**; then "Delivery is added at checkout (per day)".
  - The percentage is the server's `appliedDiscountBps`, shown with at most two decimals.
- **Acknowledgement.**
  - It is removed for selected allergens: `getAllergyGuidance` is now driven only by "other allergies", and `AllergyGuidance` only shows that text.
  - The tick stays for non-empty "other allergies" (A9).
- **Kitchen cross-contact note.** It sits next to the allergy fields, in `features/meal-plans/config/mealPlanCopy.js`, and needs client approval.
- **On "Continue to checkout".** The page saves the plan, date, answers **and the signature of the server quote shown**.

### 10.5 Selection storage and checkout

- **Selection storage version 2.**
  - Schema: `mealPlanSelectionStorageV2Schema` in `@nuede/validation/meal-plan-quote` (version 1 is kept in `mealPlans.js` and documented as legacy).
  - It adds `quoteSignature` (8 hex characters, or null).
  - A version 1 selection is migrated with a null signature, which makes the page re-quote. Anything invalid falls back to the empty selection; it never crashes.
  - The signature is cleared when the plan or the selected allergens change. "Other allergies", the date and the goal keep it.
- **`useMealPlanCheckoutQuote`** (new) fetches a fresh quote on load.
  - A missing signature (migrated data) adopts the fresh quote, whose full breakdown is shown before ordering.
  - A different signature puts the page into a "changed" state.
  - `receiveServerQuote` applies the fresh quote carried by a 409.
- **`MealPlanCheckoutSection`** shows:
  - quote loading, or an error with "Try again";
  - the blocking unresolved alert with links back to the plan and the plan list;
  - the swaps summary ("2 meals swapped for your allergies");
  - the changed-quote panel.
  - The price breakdown with delivery × days is in the order summary beside it: `CheckoutReview` now shows Meals total / Meal plan discount / Plan price / Delivery (₦fee × N days) / Estimated total. Its day-by-day meals are the personalised schedule with "Swapped" badges.
- **Submission.** `buildCheckoutSubmission` receives `selection.quoteSignature`. The Paystack "price changed" check now compares against the quote's plan price plus delivery.
- **Error handling.** `mealPlanOrderErrorAction` in `checkoutModel.js` handles two new codes; `CheckoutApiError` now carries the error `details`.
  - **409 `MEAL_PLAN_QUOTE_CHANGED`:**
    - shows "Your plan's meals or price changed", with "The plan price is now ₦X (it was ₦Y)", the changed meals (slot: old → new) and the new breakdown;
    - submit stays disabled until "Confirm the updated plan" is clicked;
    - resubmission then sends the fresh signature.
  - **422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`:** explains which day, slot and allergens can't be made safe, gives the dietitian's number and links back to the plan page.
  - All existing error paths are unchanged.
- **FAQ.** The meal-plan and allergy answers in `storefrontContent.js` are updated and marked for client approval.

### 10.6 Accessibility and responsiveness

- **Polite announcements.** Price and swap results are announced in `aria-live="polite"` regions on the plan page and in checkout ("Plan price ₦27,900. 2 meals swapped for your allergies.").
- **Alert pattern.** The unresolved alert uses the existing danger alert pattern (text and icon, `role="alert"`).
- **Mobile.** The browser check confirms there is no horizontal scroll at 320 and 390 px.

## Files touched

| File | Change |
|---|---|
| `apps/storefront/src/features/meal-plans/utils/mealPlanCatalog.js` | **New.** Menu → `CatalogProduct`, local swap preview. |
| `apps/storefront/src/features/meal-plans/utils/mealPlanQuoteModel.js` | **New.** Quote validation, price card, personalised plan, unresolved copy, diffs, schedule text. |
| `apps/storefront/src/features/meal-plans/utils/mealPlanQuoteRequest.js` | **New.** Batching, validation and error mapping for quote requests. |
| `apps/storefront/src/features/meal-plans/api/mealPlanQuoteApi.js` | **New.** `quote-meal-plan` through the Supabase Functions client. |
| `apps/storefront/src/features/meal-plans/api/mockMealPlanQuote.js` | **New.** Deterministic mock quote (preview mode). |
| `apps/storefront/src/features/meal-plans/hooks/useMealPlanQuotes.js` | **New.** TanStack Query quote hook. |
| `apps/storefront/src/features/meal-plans/hooks/useMealPlanCheckoutQuote.js` | **New.** Checkout quote state: adopt, changed, confirm, 409. |
| `apps/storefront/src/features/meal-plans/components/PlanPrice.jsx` | **New.** List price and price card. |
| `apps/storefront/src/features/meal-plans/components/UnresolvedSlotsAlert.jsx` | **New.** Blocking alert with the dietitian's number. |
| `apps/storefront/src/features/meal-plans/config/mealPlanCopy.js` | **New.** Copy needing client approval. |
| `apps/storefront/src/features/meal-plans/{api/mealPlansApi.js,utils/mealPlanModel.js,utils/mealPlanCheckout.js,storage/mealPlanSelectionStorage.js}` | No plan price; guidance from other allergies only; `resolution` in the recommendation; quote issues; selection version 2. |
| `apps/storefront/src/features/meal-plans/components/{PlanCard,PlanRecommendation,PlanSchedule,AllergyGuidance,AllergyFields,DietitianConsultation}.jsx` | UI and copy described above. |
| `apps/storefront/src/features/menu/{api/menuApi.js,utils/menuModel.js}` | `meal_slots` → `mealSlots`. |
| `apps/storefront/src/features/checkout/{api/checkoutApi.js,utils/checkoutModel.js,components/CheckoutReview.jsx,components/MealPlanCheckoutSection.jsx}` | Error details, new error copy, `mealPlanOrderErrorAction`, breakdown, swaps, reconfirm. |
| `apps/storefront/src/pages/{MealPlansPage,MealPlanDetailPage,CheckoutPage}.jsx` | Wiring as above. |
| `apps/storefront/src/features/seo/{schema/structuredData.js,utils/seoMetadata.js}`, `scripts/build-storefront.mjs` | No fixed plan price in SEO or the build filter. |
| `apps/storefront/src/features/content/config/storefrontContent.js` | Meal-plan FAQ answers (need approval). |
| `packages/validation/src/mealPlanQuote.js`, `packages/validation/src/mealPlans.js` | `mealPlanSelectionStorageV2Schema`; comment on version 1. |
| `scripts/verify-meal-plans-cycle10.test.js` | **New.** 17 tests. |
| `scripts/verify-meal-plans-cycle10-browser.mjs` | **New.** Mocked browser check. |
| `scripts/verify-meal-plans-cycle5.test.js`, `scripts/verify-cycle11-checkout.test.js` | Pre-v2 assertions updated on purpose (see below). |
| `docs/MEAL-PLANS-CYCLE10.md` | This report. It is under the git-ignored `docs/`, so it needs `git add -f`. |

No admin, Edge Function, SQL or cart-order code changed. The cart checkout contract is unchanged; a test checks it.

## Migrations

None.

## New or changed error codes

- **No new server codes.** The storefront now handles the Cycle 9 codes:
  - `MEAL_PLAN_QUOTE_CHANGED` (409): reconfirm flow.
  - `MEAL_PLAN_NO_SAFE_ALTERNATIVE` (422): explanation, dietitian's number, link back to the plan.
- **New client-side checkout issue codes** (`MEAL_PLAN_ISSUE`):
  - `meal_plan_quote_unavailable`
  - `meal_plan_no_safe_alternative`
  - `meal_plan_quote_changed`
- **Per-plan quote errors** map to the existing `meal_plan_unavailable` / `meal_plan_meal_unavailable` issues.
- **New client error code** `MEAL_PLAN_QUOTE_FAILED` (from `MealPlanQuoteError`), used when a quote request fails. `MEAL_PLAN_QUOTE_UNAVAILABLE` is used for a missing or malformed per-plan entry.
- **Changed customer copy for `ALLERGY_ACKNOWLEDGEMENT_REQUIRED`:** it now refers to "other allergies".

## Tests and results

| Command | Result |
|---|---|
| `node --test scripts/verify-meal-plans-cycle10.test.js` | **PASS**: 17/17. |
| `npm run lint` | **PASS** |
| `npm test` (in `npm run verify`) | **PASS**: 398 tests, 0 failures (381 before this cycle). |
| `npm run build` (in `npm run verify`) | **PASS**: storefront and admin. |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing:** the same `meal plans page links to nuede-lean` assertion recorded in Cycles 6–9. So `npm run verify` as a whole **does not pass**. |
| `node scripts/verify-meal-plans-cycle10-browser.mjs` | **PASS**: 5/5 checks (Microsoft Edge via Playwright, real storefront in Vite, mocked Supabase HTTP). |
| `npm run db:reset`, `npm run db:test`, `npm run test:security:cycle3` | **NOT RUN**: no Docker or Supabase CLI here. This cycle has no SQL. |

### What `verify-meal-plans-cycle10.test.js` covers

- **Catalog mapper.** Valid `CatalogProduct`s from menu rows, including grouped meals: per-option price and calories, default option, slot normalisation, unconfirmed lists and raw statuses. It also checks the menu query reads the slots and both confirmation flags.
- **Preview versus server.**
  - The local preview equals the real server quote (`buildMealPlanQuoteContext` → `quoteMealPlan` → `toPublicQuote`) for six allergy sets on fixtures.
  - In 400 seeded random catalogs (sold-out, price-pending and unavailable meals and options; unconfirmed lists; random slots and default options), the browser catalog and the server catalog produce identical swap results.
- **Price card.** The discount is hidden at 0, values use `formatKobo`, and 749 bps shows as 7.49%.
- **Quote validation.**
  - Per-plan errors are kept.
  - Unknown keys (`costTotalKobo`, `flags`, `marginChecked`) are never copied.
  - Inconsistent breakdowns and malformed fields are rejected.
- **Quote API.** It sends only `mealPlanIds` and `allergies`, batches 12 plans as 10 + 2, and maps `RATE_LIMITED`.
- **Mock quote.** It matches the server result when no margin rule applies.
- **Selection storage.** The version 2 schema, version 1 migration, invalid signatures, signature reset rules, and `quoteSignature` in the checkout submission (cart contract unchanged).
- **Checkout model.** `MEAL_PLAN_QUOTE_CHANGED` and `MEAL_PLAN_NO_SAFE_ALTERNATIVE`. Readiness issues for unresolved, changed and failed quotes, and that the tick is needed only for "other allergies".
- **Copy.** Unresolved-slot copy, the personalised plan and the "Replaces … · contains …" line, the text badge, and quote diffs.
- **Recommendation.** It uses `resolution`: a plan with safe swaps is recommended; with all plans unresolvable it gives no recommendation and the dietitian guidance.
- **Static scan.** No storefront file reads a plan `priceKobo` or mentions costs, margins or pricing flags. The mock is allowed only its literal `minMarginBps: 0`.
- **Wiring.** The hook options, the pages' wiring and accessibility attributes, and the approval markers.

### Updated existing tests

These are updated on purpose because they encoded pre-v2 behaviour:

- **Cycle 5:**
  - the selection is version 2;
  - plans have no `priceKobo` and need no price to be orderable;
  - selected allergens need no acknowledgement;
  - there is no Offer price in the plan schema;
  - the dietitian guidance is driven by `needsDietitian`;
  - checkout uses the quote's price.
- **Cycle 11 checkout:** readiness includes the quote, the contract carries the signature, and the Paystack check uses the quote's price.

### Mocked browser evidence

Evidence files are in `coverage/meal-plans-cycle10/`, which is not committed:

- `list-strike-through.png`
- `detail-dairy-swaps.png`
- `detail-unresolvable.png`
- `detail-unresolvable-390.png`
- `checkout-quote-changed.png`
- `checkout-order-created.png`
- `results.json`

The quote endpoint was answered by the real server quote code, with a 10% discount and a 20% margin rule, and with costs that don't cap the discount.

1. **List page.** It makes one no-allergy batch quote and shows ₦29,250 with ₦32,500 struck through and "Save ₦3,250". A failed quote (after its one retry) shows "Price unavailable", and Retry recovers.
2. **Dairy on the plan page.**
   - Two "Swapped" badges appear, with "Replaces Creamy Chicken · contains dairy" and "Replaces Oat Bowl · contains dairy".
   - The price updates to ₦27,900 and is announced in the polite live region.
   - The allergens section says Dairy was removed.
3. **Dairy + sesame + fish + eggs + soy.**
   - The blocking alert names Day 1 and Day 2 lunch and gives the dietitian's number.
   - The slots are marked, and "Continue to checkout" is disabled with the reason.
   - There is no horizontal scroll at 320 or 390 px.
4. **Checkout.**
   - The page shows the breakdown, the swaps summary and ₦1,500 × 2 days, for a total of ₦30,900.
   - An admin price change then makes the server return a 409 with the fresh quote. The page shows "The plan price is now ₦29,700 (it was ₦27,900)", and ordering is blocked until the customer clicks "Confirm the updated plan".
   - The resubmission carries the fresh signature, and the order is created.
   - The payload holds exactly the eight contract keys. `localStorage` holds no cost, margin or flag text, and there were no page errors.

**Safety invariant.** This cycle doesn't change the order path. The server still enforces the invariant (Cycle 9). The storefront can't weaken it: the browser only previews, and the order engine recomputes everything and rejects stale signatures (409) and unresolvable slots (422).

## Not verified

- Against real local or hosted Supabase and the deployed `quote-meal-plan` function. The browser check uses mocked HTTP.
- The real `supabase-js` Functions error object for a 409 or 422. The code reads `error.context` the same way the existing checkout code does, but it has not been exercised against a live function.
- Paystack meal-plan checkout in the browser (only the WhatsApp path was driven). The Paystack amount comparison is unit-level only.
- Screen-reader behaviour of the live regions beyond their markup.
- `npm run verify` as a whole, because of the pre-existing `test:seo` failure.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**.

- **A1**: swap order. The browser preview uses the same engine and catalog rules as the server.
- **A2**: swapped meals at their own price, so the price after swaps differs from the list price (explained on cards).
- **A3**: rounding, shown through the server's numbers only.
- **A5–A7**: the customer sees only the resulting discount (the applied %), never flags or margins.
- **A9**: the acknowledgement tick remains only for "other allergies".
- **A10**: unavailable originals still make a plan unorderable (unchanged messages).

Not used: A4, A8 and A11.

## Copy needing client approval

All of it is in `features/meal-plans/config/mealPlanCopy.js` (marked) unless noted.

1. **Kitchen cross-contact note:** "Our kitchen prepares every meal in the same space, so we can't rule out cross-contact with other allergens. If your allergy is severe, please speak to our dietitian before ordering."
2. **Swap explanation** under the day-by-day menu.
3. **Allergy field help:** "…We'll swap out any meal that contains them, or tell you if we can't."
4. **Delivery note:** "Delivery is added at checkout (per day)."
5. **Plan card note:** "Your price after allergy swaps is shown on the plan page."
6. **Plans list intro:** "Every plan is a set menu. Its price is the total of its meals, less our meal-plan discount…"
7. **FAQ answers** "How do Nuede meal plans work?" and "What if I have allergies?" (`storefrontContent.js`, marked).
8. **Inline copy in components:**
   - the unresolved-slot sentences ("We can't make Day 3 breakfast safe for a dairy allergy. Please speak to our dietitian on …");
   - "Adjusted for your allergies (N meals swapped)";
   - "Your plan's meals or price changed" / "Confirm the updated plan";
   - the dietitian card text for when no plan can be made safe;
   - the "other allergies" guidance paragraph;
   - the 409 and 422 checkout error messages in `checkoutApi.js`.

## Open questions

1. **Price shown for an unorderable plan.** When slots are unresolved, the price card still shows the server's price for the unswapped meals, under the blocking alert. Should it be hidden in that state?
2. **SEO.** Plan pages no longer publish an Offer price, because there is no fixed price. Should the build fetch a no-allergy quote at prerender time to publish one? Separately, the shared SEO description still says "five fixed plans with clear prices" (`seoConfig`, untouched).
3. **`requiresAllergyGuidance` (Cycle 9, question 3).** The storefront now calls it with "other allergies" only. Dropping its `conflicts` argument is a `packages/domain` change, so it is left for Cycle 12.
4. **List price versus swapped price.** The list and the recommendation show the no-allergy price, as the spec asks. A customer with allergies sees their own price only on the plan page. Is that acceptable?
5. **Quote rate limit (Cycle 9, question 7).** The list makes 1 request per visit and the plan page about 1 per settled allergy change (300 ms debounce, plus refetch on focus). 120 per 10 minutes looks comfortable.
6. **Carried over from Cycles 6–9:**
   - the admin still requires a plan price (Cycle 11);
   - the pre-existing `test:seo`, `015` and `001` failures, and the `016` collation error;
   - database tests not run (no Docker);
   - force-adding the `docs/` reports;
   - committing the Cycle 6–10 work (everything is still uncommitted).
