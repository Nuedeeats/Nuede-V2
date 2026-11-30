# Meal Plan v2: Development Cycles

Allergen substitution, dynamic pricing and margin protection for the Nuede meal plans.

This file holds every cycle for the change. Save it in the repository as
`docs/MEAL-PLAN-V2-CYCLES.md` and commit it before starting cycle 6.

It covers items 1–3 of the client's *Nuede Website Feedback & Functional Requirements*.
Item 4 (allergens vs. preferences) is out of scope.

Approach: **Option A**. The fixed, admin-built meal plans stay. What changes:

1. **Allergen swaps.** A customer's selected allergens are removed from their plan by
   automatic, deterministic meal swaps. If no safe swap exists, the order is blocked and
   flagged. It is never filled with an unsafe meal.
2. **Calculated price.** A plan's price is no longer a fixed number typed by the admin. It
   is the sum of the (possibly swapped) meals' own prices, minus an admin-set meal-plan
   discount.
3. **Margin protection.** Before any price is shown or charged, the discount is checked
   against an admin-set minimum margin and/or minimum price, using admin-only cost prices.

---

## Reusable prompt for Claude Code

Start a **fresh Claude Code session for each cycle**. Change only the cycle number, then
paste:

```text
You are implementing Meal Plan v2, Cycle {{N}}, in this repository.

1. Read docs/MEAL-PLAN-V2-CYCLES.md: the introduction, "Shared rules for every cycle",
   "Decisions already made", "Assumptions to confirm with the client", and the full
   section for Cycle {{N}}. Ignore the other cycle sections except where Cycle {{N}}
   refers to them.
2. Read every earlier Meal Plan v2 report that exists (docs/MEAL-PLANS-CYCLE6.md up to
   Cycle {{N}} minus 1). If the previous cycle's report is missing, or lists unresolved
   blockers that affect this cycle, stop and tell me before writing any code.
3. Read every file listed under "Read first" for Cycle {{N}}, then give me a short plan:
   the files you will create or change, the migrations, and the tests. Then implement it.
4. Implement only Cycle {{N}}. Follow the shared rules exactly, especially the safety
   invariant, integer-kobo money, basis-point percentages, server authority, keeping cost
   and margin data out of anything public, and new migrations only. Don't refactor
   unrelated code or change cart-order behaviour.
5. Run the verification listed for the cycle (and npm run verify). Fix failures caused by
   your changes. If a command can't run in this environment, say so. Never report it as
   passed.
6. Write docs/MEAL-PLANS-CYCLE{{N}}.md covering: what changed, files touched, migrations,
   new or changed error codes, tests and their results, anything not verified, which
   assumptions (A1–A11) the work relies on, and open questions.
7. Stop. Summarise the result for me in a few lines. Do not start the next cycle.
```

If a session runs out of context partway through a cycle, start a new session with the
same prompt and add this line at the end:
*"Cycle {{N}} is partly done. Check git status and the diff first, then continue from
where it stopped."*

---

## Cycle overview

| Cycle | Outcome | Deployable alone? |
|---|---|---|
| 6 | Schema for meal slots, cost prices, pricing settings, order fields | Yes (additive) |
| 7 | Admin can tag meal slots, enter cost prices, set pricing rules | Yes, with 6 |
| 8 | Pure, fully tested substitution and pricing functions | No customer effect |
| 9 | Quote endpoint; checkout enforces swaps, pricing and margins | **No, ship with 10–12** |
| 10 | Customers see swaps, blocked slots and the price breakdown | **No, ship with 9, 11, 12** |
| 11 | Admin sees plan pricing and margins, allergen coverage, swaps on orders | **No, ship with 9, 10, 12** |
| 12 | End-to-end checks, docs, release and data-readiness checklist | Final |

**Release order:**
- Cycles 6 and 7 can go live early, so the client can start tagging meals and entering
  cost prices while cycles 8–12 are built.
- Cycles 9–12 must be released together. After cycle 9 the server charges calculated
  prices, but the storefront still shows the old fixed price until cycle 10.

**Between cycles:** review the diff and the cycle report. Answer any open questions (or ask
the client) before starting the next cycle.

**Contents**

- [Shared rules for every cycle](#shared-rules-for-every-cycle)
- [Decisions already made](#decisions-already-made)
- [Assumptions to confirm with the client](#assumptions-to-confirm-with-the-client)
- [Meal Plans Cycle 6 — Database foundation](#meal-plans-cycle-6--database-foundation)
- [Meal Plans Cycle 7 — Admin data-entry controls](#meal-plans-cycle-7--admin-data-entry-controls)
- [Meal Plans Cycle 8 — Substitution & pricing engine (pure logic)](#meal-plans-cycle-8--substitution--pricing-engine-pure-logic)
- [Meal Plans Cycle 9 — Server: quote endpoint & order engine](#meal-plans-cycle-9--server-quote-endpoint--order-engine)
- [Meal Plans Cycle 10 — Storefront customer experience](#meal-plans-cycle-10--storefront-customer-experience)
- [Meal Plans Cycle 11 — Admin visibility](#meal-plans-cycle-11--admin-visibility)
- [Meal Plans Cycle 12 — Hardening, documentation & release](#meal-plans-cycle-12--hardening-documentation--release)

---

## Shared rules for every cycle

**Read first.** Before changing anything, read `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT.md`,
`docs/DATABASE.md`, `docs/SECURITY.md`, and the source files named in the cycle. Match the
existing patterns (file layout, JSDoc comments, Zod schemas in `packages/validation`, pure
logic in `packages/domain`, TanStack Query hooks, `OrderError` codes, audit triggers).

**Scope.** Implement only the current cycle. Do not refactor unrelated code. Cart (non-plan)
orders must behave exactly as before; prove it with the existing tests.

**Safety invariant (non-negotiable).** A meal plan order must never be created in which any
scheduled meal (product allergens ∪ chosen variant allergens) contains an allergen the
customer selected. When the customer selected at least one allergen, every scheduled meal's
allergens must also be admin-confirmed, because an unconfirmed empty list proves nothing.
If this cannot be guaranteed for a slot, the order is rejected. Every cycle that touches
the order path must include a test for this.

**Money.** All money is integer kobo (`bigint` in SQL, safe integers in JS). Never use
floating point for money. Percentages are stored as integer **basis points**
(1% = 100 bps). The admin UI converts percentages with at most two decimal places.

**Server is authoritative.** The browser may preview, but every price, swap and margin check
is recomputed on the server at checkout. Cost prices and margin results never leave the
admin app or the server; they must not appear in any public table, view, query or Edge
Function response.

**Database.**
- New migrations only; never edit an existing migration. Use a timestamp later than the
  newest file in `supabase/migrations/`.
- When redefining a function or trigger that has been redefined before (for example
  `private.audit_product_change`, `public.create_order_atomic`,
  `private.meal_plan_publish_problem`), start from its **newest** definition across all
  migrations.
- New pgTAP files continue the numbering in `supabase/tests/database/` (next is `016_…`).
- Never run `supabase link`, `supabase db push`, or anything with `--linked`, and never
  point reset or fixture scripts at a hosted project.

**Tests.** New Node tests go in `scripts/verify-meal-plans-cycleN.test.js` (N = cycle number).
Run `npm run verify`. When local Supabase is available, also run `npm run db:reset`,
`npm run db:test`, and `npm run test:security:cycle3`. If something cannot be run in your
environment, say so explicitly in the report. Do not claim it passed.

**Report.** Finish each cycle by writing `docs/MEAL-PLANS-CYCLEN.md` covering: what changed,
files touched, migrations, new error codes, tests added and their results, anything not
verified, and open questions.

## Decisions already made

- D1. Option A: fixed admin-built plans remain; the customer still chooses plan, start date,
  goal and allergies. Duration and slots are still set per plan by the admin.
- D2. Feedback item 4 (allergens vs. preferences) is out of scope.
- D3. The plan's old `meal_plans.price_kobo` stops being used for pricing. The column is
  kept (deprecated) so history is preserved.
- D4. Delivery is unchanged: zone fee × plan days.
- D5. Swaps are decided by a deterministic function shared by browser, server and admin, so
  the same inputs always produce the same plan.

## Assumptions to confirm with the client

Build with these defaults; each is isolated so it can be changed later. List any that are
still unconfirmed in each cycle report.

- A1. **Swap preference order:** first a safe option of the same meal; otherwise another
  meal tagged for the same slot, preferring one not already used that day, then the closest
  calories, then the closest price.
- A2. **Swapped meals are priced at their own price**, so a plan's price can go up or down
  slightly after swaps.
- A3. **Rounding:** the discounted price is rounded **up** to the nearest whole naira, never
  above the undiscounted total.
- A4. **Margin definition:** margin = (price − cost) ÷ price.
- A5. **When the discount would break the margin**, the discount is automatically reduced
  just enough to meet it, rather than refusing the order.
- A6. **If the meals are below margin even at full price**, the plan is sold at the full
  (undiscounted) price and the admin is warned. It is not blocked.
- A7. **If a margin rule is set but any meal in the plan has no cost price**, no discount is
  applied to that plan and the admin is warned.
- A8. **Maximum discount** the admin can set: 50%.
- A9. **"Other allergies" free text** cannot be matched automatically, so the existing
  read-guidance-and-acknowledge step remains for it only.
- A10. If an originally scheduled meal is sold out or unavailable, current behaviour is kept
  (the plan cannot be ordered). Swaps are for allergens only.
- A11. Pricing settings and cost prices are editable by the same roles that can edit
  checkout settings today.

---

## Meal Plans Cycle 6 — Database foundation

### Goal

Add every table, column, constraint, policy and audit rule that Meal Plan v2 needs, without
changing any customer-visible behaviour. After this cycle the app works exactly as before.

### Read first

- `supabase/migrations/20261103000100_create_fixed_meal_plans.sql` (allergens, meal plans,
  `private.is_unique_key_subset`, audit trigger redefinitions, publish guard)
- `supabase/migrations/20260831000100_create_database_foundation.sql` (`products`,
  `product_variants`, `orders`, `order_items`, `checkout_settings` singleton pattern)
- `supabase/migrations/20260831000200_enable_auth_and_rls.sql` and
  `20260903000100_enable_admin_checkout_settings.sql` (RLS and grant patterns,
  `private.is_active_admin()`)
- `supabase/migrations/20260831000300_audit_admin_catalog_changes.sql` (audit conventions)
- The newest definitions of `private.audit_product_change` and `private.audit_variant_change`
- `docs/DATABASE.md`, `docs/PUBLIC-VIEW-SECURITY.md`

### Scope

In: one new migration, pgTAP tests, `docs/DATABASE.md` update, seed data for local dev.
Out: any JavaScript, Edge Function, `create_order_atomic`, or meal-plan publish guard change
(those come in cycle 9).

### Requirements

#### 6.1 Meal slot eligibility on meals

- Add `public.products.meal_slots text[] not null default '{}'`, constrained with
  `private.is_unique_key_subset(meal_slots, array['breakfast','lunch','dinner','snack'])`.
  It lists the slots a meal may be **swapped into**. Variants inherit their product's slots.
- Redefine `private.audit_product_change` (from its newest version) so `meal_slots` is part
  of the compared field list.
- Customers must be able to read `meal_slots` exactly as they read `allergens` today. If the
  project uses column-level grants for `anon`/`authenticated` on `products`, grant `select`
  on the new column. Do the same check for `allergens_confirmed` on products and variants;
  the storefront will need it in cycle 10.
- **Backfill:** set each product's `meal_slots` to the distinct slots it is already
  scheduled in across `meal_plan_items`. Add a SQL comment saying the client must review
  these tags in the admin.

#### 6.2 Cost prices (admin-only)

- Create `public.meal_costs`:
  - `id uuid pk`, `product_id uuid null`, `variant_id uuid null`, `cost_kobo bigint not null`,
    `updated_at`, `updated_by` (FK to `admin_users`, `on delete set null`).
  - Exactly one of `product_id` / `variant_id` is set.
  - `cost_kobo >= 0`.
  - Unique per product and unique per variant (partial unique indexes).
  - FKs cascade on product/variant delete.
  - A trigger rejects a `product_id` row for a **grouped** product (grouped meals are costed
    per variant, matching how they are priced).
- RLS on, with **no** `anon` grants. Active admins can select/insert/update/delete. Follow the
  same admin role rules used for `checkout_settings` (assumption A11).
- Not added to the Realtime publication.
- Audit trigger writing `meal_cost_set`, `meal_cost_changed`, `meal_cost_removed` to
  `admin_audit_log`, following the existing audit trigger conventions (security definer,
  `search_path = ''`, no audit row without an active admin actor).

#### 6.3 Meal plan pricing settings (singleton)

- Create `public.meal_plan_pricing_settings`, modelled on `checkout_settings`:
  - `id boolean pk default true` with the singleton check.
  - `discount_bps integer not null default 0` with check `between 0 and 5000` (A8).
  - `min_margin_bps integer not null default 0` with check `between 0 and 9000`.
  - `min_price_per_meal_kobo bigint null` with check `>= 0`.
  - `updated_at`, `updated_by`.
- Insert the single row in the migration. Add a delete-prevention trigger.
- RLS: active admins may select and update. No `anon` access. Not in Realtime.
- Audit action `meal_plan_pricing_changed` with previous and new values.

#### 6.4 Order snapshot fields

Add nullable columns to `public.orders` (historical rows stay null):

- `meal_plan_meals_total_kobo bigint` (sum of meal prices before discount)
- `meal_plan_discount_kobo bigint`
- `meal_plan_discount_bps_applied integer`
- `meal_plan_cost_total_kobo bigint` (null when any cost was missing)
- `meal_plan_pricing_flags text[] not null default '{}'`, subset of
  `discount_capped_by_margin`, `min_price_floor_applied`, `below_margin_at_full_price`,
  `cost_missing`
- `meal_plan_substitution_count integer`

Constraints (`NOT VALID` where the project does that for historical safety):

- All of these are null/empty for `order_type <> 'meal_plan'`.
- Values are non-negative.
- When `meal_plan_meals_total_kobo` is set:
  `meal_plan_discount_kobo = meal_plan_meals_total_kobo - subtotal_kobo`.

Add nullable columns to `public.order_items`:

- `replaced_product_id uuid` (FK `on delete set null`)
- `replaced_variant_id uuid` (FK `on delete set null`)
- `replaced_product_name text`
- `replaced_variant_name text`
- `substitution_allergens text[] not null default '{}'` (allergen key subset)

Add constraints so that a name is present whenever a replaced id is present, and so that
`substitution_allergens` is non-empty only on substituted lines. Existing order RLS covers
these columns; confirm no public view exposes them.

#### 6.5 Seed data

Update `supabase/seed.sql` so local dev has: `meal_slots` on seeded meals; cost rows for
most (not all) seeded meals and variants, so the "missing cost" path is testable; and
pricing settings of 10% discount, 20% margin, no minimum price.

### Tests (`supabase/tests/database/016_meal_plan_v2_foundation.test.sql`)

- Columns, defaults and checks exist; invalid slot keys, negative costs, an out-of-range
  `discount_bps`, and both or neither of product/variant on `meal_costs` are rejected.
- Grouped product cost rows are rejected; variant cost rows are accepted.
- Singleton cannot be deleted or duplicated.
- **RLS:** `anon` and a non-admin authenticated user can read neither `meal_costs` nor
  `meal_plan_pricing_settings`, and cannot write them. An inactive admin cannot. An active
  admin can.
- `anon` can still read `products.meal_slots`.
- Audit rows are written for cost and settings changes and for `meal_slots` edits.
- The backfill sets slots from existing schedules.
- Order and order-item constraints accept historical-shaped rows and reject inconsistent
  new ones.

### Acceptance criteria

- `npm run verify` passes with no JavaScript changes.
- `npm run db:reset && npm run db:test && npm run test:security:cycle3` pass locally (or the
  report says why they could not run).
- `docs/DATABASE.md` documents every new table and column.
- Report written to `docs/MEAL-PLANS-CYCLE6.md`.

---

## Meal Plans Cycle 7 — Admin data-entry controls

### Goal

Let the client enter the data the new features depend on, from the admin dashboard and
without code changes:

- which slots each meal can be swapped into;
- cost prices;
- the meal-plan discount, minimum margin and minimum price rules.

Nothing customer-facing changes. Together with cycle 6, this can be released early so the
client can start data entry.

### Read first

- `docs/MEAL-PLANS-CYCLE6.md`
- `apps/admin/src/pages/MenuPage.jsx`, `SettingsPage.jsx`
- `apps/admin/src/features/catalog/components/ProductEditorDialog.jsx`,
  `GroupedProductEditorDialog.jsx`, `VariantEditorDialog.jsx`, `AllergenFields.jsx`,
  `ProductList.jsx`, `ProductFilters.jsx`
- `apps/admin/src/features/catalog/api/catalogApi.js`, `hooks/useCatalog.js`,
  `utils/catalogUtils.js`
- `apps/admin/src/features/checkout-settings/` (singleton settings pattern)
- `packages/validation/src/catalog.js`, `packages/validation/src/mealPlans.js`,
  `packages/domain/src/currency.js` (`koboToNairaInput` and naira/kobo conversion)

### Scope

In: admin UI, admin API functions, shared validation schemas, tests.
Out: storefront, Edge Functions, pricing/substitution logic, the meal plans admin page.

### Requirements

#### 7.1 Meal slot tags

- Add a "Can be swapped into" checkbox group (Breakfast, Lunch, Dinner, Snack) to the
  standard and grouped meal editors, next to the allergen fields. Use `MEAL_SLOTS` labels
  from `packages/validation/src/mealPlans.js`.
- Help text: "Used when a customer's allergies require a swap. Leave empty if this meal
  should never be used as a replacement."
- Save via the existing product update path. Extend the catalog Zod schema to accept
  `mealSlots`.

#### 7.2 Cost prices

- Standard meal editor: add an optional "Cost price (NGN)" field.
- Variant editor (grouped meals): add the same field per variant.
- Load and save costs through **new** functions in `catalogApi.js` that read and write
  `meal_costs`. Never select cost columns in the shared product query, so costs can't leak
  into code paths shared with anything public. Clearing the field deletes the row.
- Under the price and cost inputs, show a live hint: "Margin at full price: 32%". Use the
  A4 definition. Show a warning colour when the cost is at or above the price.
- Validation: non-negative, at most two decimals, converted to integer kobo with the
  existing currency helpers. Never use float maths on kobo.

#### 7.3 Gaps view on the Menu page

- Add two filters/badges to the product list: "No cost price" and "No swap slots". Apply
  them to available, customer-visible meals only.
- Show counts (for example "6 meals have no cost price") so the client can work through the
  gaps.

#### 7.4 Meal plan pricing settings

- Add a "Meal plan pricing" panel to `SettingsPage.jsx`, following the checkout-settings
  pattern (hook, API module, optimistic-safe save, toast, error state).
- Fields:
  - Meal plan discount (%): 0–50, up to two decimals.
  - Minimum profit margin (%): 0–90, up to two decimals. 0 means off.
  - Minimum price per meal (NGN): optional; empty means off.
- New shared schema `packages/validation/src/mealPlanPricing.js`. Export it through the
  package's `exports` map, and add exact percent↔bps conversion helpers (no float error:
  parse the string, don't multiply a float).
- Explanatory copy, plainly worded:
  - "Plan price = sum of the plan's meal prices minus this discount."
  - "If the discount would push a plan below the minimum margin, the discount is
    automatically reduced for that plan."
  - "The margin check needs a cost price for every meal in the plan. Plans with missing
    costs get no discount."
- Include a small worked example that updates as the values change. For instance:
  "₦50,000 of meals → customer pays ₦45,000".

### Tests (`scripts/verify-meal-plans-cycle7.test.js`)

- Percent↔bps conversion (0, 0.01, 7.5, 12.34, 50; rejects 50.01, -1 and three decimals).
- Naira↔kobo for costs, including large values and rejected inputs.
- Schemas accept and reject the right shapes; the `mealSlots` subset is enforced.
- API payload builders send only the intended columns. Costs never appear in the
  product-list query string.
- Margin hint function (put it in `packages/domain/src/currency.js` or a new domain module):
  rounding and the cost ≥ price case.
- Existing catalog and settings tests still pass.

### Acceptance criteria

- An admin can tag slots, set and clear costs (standard and per variant), and change the
  pricing settings. Each change is audited.
- A non-admin session cannot load the cost or settings data (verified by RLS from cycle 6;
  the UI handles the permission error gracefully).
- `npm run verify` passes. Report written to `docs/MEAL-PLANS-CYCLE7.md`, including a short
  "how to enter your data" note for the client.

---

## Meal Plans Cycle 8 — Substitution & pricing engine (pure logic)

### Goal

Build the two core algorithms as pure, deterministic, heavily tested functions in
`packages/domain`, so the browser (preview), the server (authoritative) and the admin
(margin preview) all run the same code. Nothing is wired into the app in this cycle.

### Read first

- `docs/MEAL-PLANS-CYCLE6.md`, `docs/MEAL-PLANS-CYCLE7.md`
- `packages/domain/src/mealPlans.js` (`derivePlanAllergens`, `findAllergyConflicts`,
  `recommendMealPlan`, `expandPlanSchedule`) and `packages/domain/package.json`
- `packages/validation/src/mealPlans.js` (allergen, slot and goal keys)
- `supabase/functions/_shared/order/catalog.js` (what makes a meal or variant orderable)
- `supabase/functions/_shared/order/pricing.js` (safe integer patterns)

### Scope

In: new domain modules, exports, unit tests. A backward-compatible update to
`recommendMealPlan`.
Out: any UI, Edge Function, SQL, or change to existing callers' behaviour.

Rules for these modules: no I/O, no `Date`, no randomness, no imports from `apps/` or
`supabase/`. Inputs are plain objects/Maps; outputs are frozen. The same inputs must always
give the same output.

### Requirements

#### 8.1 Catalog shape

Document a JSDoc typedef used by both functions:

```
CatalogProduct {
  id, productType: 'standard'|'grouped', status, priceKobo|null,
  allergens: string[], allergensConfirmed: boolean, mealSlots: string[],
  calories: number|null, sortOrder: number, defaultVariantId: string|null,
  variants: [{ id, status, priceKobo|null, allergens, allergensConfirmed,
               calories|null, sortOrder }]
}
catalog: Map<productId, CatalogProduct>
```

Helpers to write and export:

- `mealAllergens(product, variant)`: canonical union of the product's and variant's
  allergens.
- `isMealConfirmed(product, variant)`: true only if the product is confirmed and, when a
  variant is chosen, the variant is too.
- `isMealOrderable(product, variant)`: mirror the rules in the order engine's catalog
  checks. That means an available product; standard meals have a price; grouped meals need
  an available, priced variant. If the rules can't be mirrored without duplication, extract
  them to the domain package and make the server import them.
- `mealPriceKobo(product, variant)`: the standard product's price or the variant's price.
  Throws if missing.

#### 8.2 `substitutePlanMeals({ items, catalog, allergies })`

`items` are `{ dayNumber, mealSlot, productId, variantId }`. Process them in day order, then
slot order (breakfast, lunch, dinner, snack).

For each item:

1. If `allergies` is empty, keep the item unchanged.
2. If the original meal is confirmed and contains none of `allergies`, keep it.
3. **Same meal, other option:** if the product is grouped, consider its other variants that
   are orderable, confirmed and safe. Pick the product's default variant if it qualifies,
   otherwise the lowest `sortOrder`, then `id`.
4. **Other meal:** consider every other product that is orderable, has `mealSlot` in
   `mealSlots`, and has a safe, confirmed choice. For a grouped product, that choice is the
   default variant if it qualifies, otherwise the first qualifying variant by `sortOrder`
   then `id`. Rank candidates by, in order:
   - not already used earlier **the same day** (unused first);
   - how many times already used as a substitute in this plan (fewer first);
   - absolute calorie difference from the original (unknown calories last);
   - absolute price difference from the original;
   - `sortOrder`;
   - `id` (string compare).
5. If nothing qualifies, record the slot as unresolved.

Return (frozen):

```
{
  items: [{ dayNumber, mealSlot, productId, variantId,
            replaced: null | { productId, variantId },
            reasonAllergens: string[] }],      // which selected allergens forced the swap
  unresolved: [{ dayNumber, mealSlot, productId, variantId,
                 reason: 'allergen'|'unconfirmed', allergens: string[] }],
  substitutionCount,
  planAllergens                                  // union over resolved items, canonical
}
```

Unresolved slots keep their original meal in `items` (so the schedule can still be shown),
but callers must treat any non-empty `unresolved` as "cannot be ordered".

#### 8.3 `priceMealPlan({ items, catalog, costs, settings })`

- `costs`: `Map` keyed by `product:<id>` / `variant:<id>` → cost kobo, or `null` when the
  caller has no access to costs (the browser).
- `settings`: `{ discountBps, minMarginBps, minPricePerMealKobo|null }`.

Use `BigInt` internally for multiplication/division and return safe-integer Numbers. Throw
on overflow or a missing price. Steps:

1. `mealsTotal` = Σ `mealPriceKobo` over items. `mealCount` = number of items.
2. `discounted = mealsTotal − floor(mealsTotal × discountBps / 10000)`, then round **up** to a
   multiple of 100 kobo, and cap at `mealsTotal` (A3).
3. `costTotal` = Σ costs, or `null` if `costs` is null or any meal has no cost.
4. If `minMarginBps > 0` and `costTotal === null` → `subtotal = mealsTotal`; add flag
   `cost_missing` (A7). (When `costs` is null, i.e. browser preview, return
   `marginChecked: false` instead and don't add the flag.)
5. Otherwise:
   - `marginFloor = minMarginBps > 0 ? ceil(costTotal × 10000 / (10000 − minMarginBps)) : 0`
   - `minPriceFloor = minPricePerMealKobo != null ? minPricePerMealKobo × mealCount : 0`
   - `subtotal = discounted`
   - if `marginFloor > subtotal` → `subtotal = marginFloor`, flag `discount_capped_by_margin`
   - if `minPriceFloor > subtotal` → `subtotal = minPriceFloor`, flag `min_price_floor_applied`
   - round `subtotal` up to a multiple of 100 kobo, then cap at `mealsTotal`
   - if `marginFloor > mealsTotal` → replace `discount_capped_by_margin` with
     `below_margin_at_full_price` (A6)
6. `discount = mealsTotal − subtotal`;
   `appliedDiscountBps = mealsTotal ? floor(discount × 10000 / mealsTotal) : 0`.

Return `{ mealsTotalKobo, discountKobo, subtotalKobo, appliedDiscountBps, costTotalKobo,
flags, marginChecked }`.

**Worked examples (must be unit tests with these exact numbers):**

| # | meals total | discount | margin | min/meal | cost total | → subtotal | discount | bps | flags |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 5,000,000 | 1000 | 0 | — | any | 4,500,000 | 500,000 | 1000 | — |
| 2 | 5,000,000 | 1000 | 2000 | — | 3,800,000 | 4,750,000 | 250,000 | 500 | discount_capped_by_margin |
| 3 | 5,000,000 | 1000 | 2000 | — | 4,200,000 | 5,000,000 | 0 | 0 | below_margin_at_full_price |
| 4 | 5,000,000 | 1000 | 2000 | — | one cost missing | 5,000,000 | 0 | 0 | cost_missing |
| 5 | 1,234,567 | 750 | 0 | — | any | 1,142,000 | 92,567 | 749 | — |
| 6 | 5,000,000 (15 meals) | 1500 | 0 | 300,000 | any | 4,500,000 | 500,000 | 1000 | min_price_floor_applied |
| 7 | 5,000,000 | 0 | 0 | — | any | 5,000,000 | 0 | 0 | — |

#### 8.4 `mealPlanQuoteSignature({ planId, items, subtotalKobo })`

A stable change-detection string. Build the canonical text
`v1|<planId>|<day>:<slot>:<productId>:<variantId or ->;…|<subtotalKobo>` from items sorted
by day and slot, and return FNV-1a 32-bit as 8 lowercase hex characters. It is not a
security token (the server always recomputes). It only tells the server that the customer
saw the same meals and price.

#### 8.5 `recommendMealPlan` update (backward compatible)

Accept an optional per-plan `resolution: { unresolvedCount, substitutionCount }`.

- When present, a plan is recommendable if it is orderable and `unresolvedCount === 0`.
- Ranking: no unresolved slots, then goal match, then fewer substitutions, then
  `sortOrder`.
- Add `allPlansUnresolvable` alongside the existing `allPlansConflict`.

When `resolution` is absent, behaviour must be exactly the same as today. The existing tests
must pass unchanged.

#### 8.6 Exports

Add `./meal-plan-substitution` and `./meal-plan-pricing`, or one `./meal-plan-v2`, to
`packages/domain/package.json`, following the existing export map.

### Tests (`scripts/verify-meal-plans-cycle8.test.js`)

- **Safety property test:** use a seeded PRNG (inside the test file only) to generate at
  least 2,000 random catalogs, plans and allergy sets. Assert that every resolved item not
  listed in `unresolved` is confirmed and contains none of the allergies. Assert that every
  item in `unresolved` really has no qualifying alternative (check by brute force).
- Determinism: the same inputs (including shuffled Map insertion order) give identical
  output.
- No allergies → output equals input, zero substitutions.
- Same-meal variant is preferred over another meal. Default variant is preferred.
- Same-day repeat avoided when possible. Substitutes are spread across the plan.
- Slot tagging is respected; untagged meals are never used as substitutes.
- Unconfirmed originals are swapped when allergies exist; unconfirmed candidates are never
  chosen.
- Sold-out, hidden or unpriced candidates are never chosen.
- All seven pricing examples, plus overflow, a missing price throwing, `costs = null`
  preview mode, and `discountBps = 5000`.
- Signature: stable, and changes when any meal or the subtotal changes.
- `recommendMealPlan`: the existing behaviour is unchanged without `resolution`; new
  ranking with it.

### Acceptance criteria

- New functions are exported, documented with JSDoc, and have no side effects.
- `npm run verify` passes. Report written to `docs/MEAL-PLANS-CYCLE8.md`.

---

## Meal Plans Cycle 9 — Server: quote endpoint & order engine

### Goal

Make the server the single source of truth for swaps, prices and margins:

- a new public **quote** Edge Function the storefront calls before showing a price;
- checkout recomputes everything, enforces the safety invariant, charges the computed
  price, and records swaps and pricing on the order.

> ⚠️ Do not deploy this cycle to production on its own. Release it together with
> cycles 10–12.

### Read first

- `docs/MEAL-PLANS-CYCLE6.md` … `CYCLE8.md`
- `supabase/functions/_shared/order/` — all files, especially `engine.js`, `mealPlan.js`,
  `catalog.js`, `snapshots.js`, `pricing.js`, `persistence.js`, `response.js`, `errors.js`,
  `schema.js`
- `supabase/functions/create-whatsapp-order/`, `initialize-paystack/`,
  `_shared/whatsapp.js`, `_shared/rateLimit.js`, `_shared/requestBody.js`, `_shared/cors.js`
- `packages/validation/src/checkout.js` (meal-plan checkout request)
- The newest definitions of `public.create_order_atomic`,
  `private.meal_plan_publish_problem` and `private.guard_meal_plan_publication`
- `supabase/functions/README.md`, `docs/SECURITY.md`
- Existing tests: `scripts/verify-cycle12-order-engine.test.js`,
  `verify-meal-plans-cycle*.test.js`, `verify-cycle13-whatsapp.test.js`,
  `verify-cycle14-paystack.test.js`

### Scope

In: Edge Functions, shared order code, checkout validation schema, one migration, tests.
Out: storefront and admin UI (cycles 10–11). Cart orders must be unaffected.

### Requirements

#### 9.1 Shared quote loader — `_shared/order/mealPlanQuote.js`

`loadMealPlanQuoteContext(client, planIds)` uses the service-role client to load:

- the plans and their items;
- a catalog of every product/variant that could be a swap candidate (available,
  customer-visible, with the columns from cycle 8's `CatalogProduct`), plus every product
  and variant referenced by the plans' schedules;
- all `meal_costs` for those products/variants;
- `meal_plan_pricing_settings`.

Keep it to a small, fixed number of queries (no per-meal queries).

`quoteMealPlan(context, plan, allergies)` runs `substitutePlanMeals` → `priceMealPlan` →
`mealPlanQuoteSignature` and returns the full internal result, including costs and flags.

`toPublicQuote(result)` is the only function allowed to shape data for customers. It
returns plan id, resolved schedule (day, slot, productId, variantId, replaced,
reasonAllergens), unresolved slots, `planAllergens`, `mealsTotalKobo`, `discountKobo`,
`subtotalKobo`, `appliedDiscountBps`, and `quoteSignature`. It must **never** include cost
totals, flags, margin settings or `marginChecked`. Write a test that fails if any other key
appears.

#### 9.2 New Edge Function `quote-meal-plan`

Same structure as the existing functions (`index.js`, `handler.js`, `deno.json`, CORS, body
size limit, rate limit).

- Input (Zod schema in `packages/validation`): `{ mealPlanIds: uuid[1..10], allergies:
  allergenKey[] }`.
- Only published plans (`available` or `sold_out`) are quoted. Hidden or unknown IDs return
  a per-plan `{ id, error: 'MEAL_PLAN_NOT_AVAILABLE' }` rather than failing the batch.
- Output: `{ quotes: [publicQuote | error] }`.
- Nothing is persisted, and no customer data is logged.
- Return 405 for anything other than POST/OPTIONS, matching the existing functions.

#### 9.3 Order engine changes (`mealPlan.js`, `engine.js`, `snapshots.js`)

- `assertMealPlanOffered` no longer requires `plan.price_kobo`.
- `loadFixedMealPlan` uses the shared loader and `quoteMealPlan` with the customer's
  allergies.
- **Unresolved slots** → throw `OrderError('MEAL_PLAN_NO_SAFE_ALTERNATIVE', …, { status:
  422, stage: 'meal_plan' })`. The message names the day(s), slot(s) and allergen(s) and
  gives `DIETITIAN_PHONE`. Details list each unresolved slot.
- **Remove** the acknowledge-and-order-anyway path for selected allergens. Keep the
  acknowledgement **only** for non-empty "other allergies" (A9).
  `requiresAllergyGuidance` should now be driven by other allergies alone. Update its JSDoc.
- **Defensive final check:** after substitution, re-derive allergens for every resolved item
  from the loaded catalog. If any selected allergen or unconfirmed meal is still present,
  throw a 500 `ORDER_CREATION_FAILED` and never persist. Comment it as the last line of
  defence.
- **Quote signature:** the meal-plan checkout request gains a required `quoteSignature`
  (8 hex chars). If the recomputed signature differs → 409 `MEAL_PLAN_QUOTE_CHANGED`, whose
  details contain the fresh public quote, so the storefront can show what changed.
- Swapped meals go through the same `validateMealPlanContext` availability checks as
  originals.
- Snapshot:
  - `subtotal_kobo = subtotalKobo` (not the old plan price);
  - delivery is unchanged (zone fee × days);
  - every order item keeps its own `unit_base_price_kobo`;
  - swapped lines get `replaced_*` ids/names and `substitution_allergens`;
  - the order gets `meal_plan_meals_total_kobo`, `meal_plan_discount_kobo`,
    `meal_plan_discount_bps_applied`, `meal_plan_cost_total_kobo`,
    `meal_plan_pricing_flags` and `meal_plan_substitution_count`.
- The success response's `mealPlan` summary gains `mealsTotalKobo`, `discountKobo`,
  `subtotalKobo` and a `substitutions` list. It must not include costs or flags.

#### 9.4 WhatsApp message (`_shared/whatsapp.js`)

- Swapped meals read like: `Day 2 · Lunch: Chicken Salad Bowl (swapped from Creamy
  Chicken – dairy)`.
- Add price lines: meals total, meal plan discount (with %), plan price, delivery, total.
- Keep within the existing message-length handling.

#### 9.5 Migration

- Redefine `create_order_atomic` from its newest version to insert the new order and
  order-item columns. Validate in SQL that the discount equals meals total minus subtotal,
  and that the swap fields are consistent.
- Drop the `meal_plans_visible_price_required` constraint. Update
  `meal_plan_publish_problem` so a price is no longer required to publish. Instead, every
  scheduled meal must be priced (a standard price, or the scheduled variant's price).
- Comment `meal_plans.price_kobo` as deprecated (kept for history, unused for pricing).

#### 9.6 Paystack

Confirm that `initialize-paystack` charges the persisted order total, so the discounted
price flows through without any Paystack-specific change. Add a test proving it.

### Tests

`scripts/verify-meal-plans-cycle9.test.js` plus updates to existing order-engine tests:

- Customer with dairy → dairy meals swapped, order persisted with swap fields, price = sum
  of resolved meals minus discount.
- No allergies → same meals; price = discounted meals total; no swap fields.
- Unresolvable slot → 422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`, nothing persisted.
- "Other allergies" without acknowledgement → existing 422; with it → success.
- Selected-allergen conflicts no longer require or accept an acknowledgement.
- Stale `quoteSignature` (price changed by admin, or a meal sold out) → 409 with a fresh
  quote.
- Margin cases 2–4 from cycle 8 produce the right persisted columns and flags.
- Defensive check: an injected bad substitution result is rejected and not persisted.
- Run the cycle 8 random safety generator through `resolveFixedMealPlan` (≥ 500 cases):
  any persisted snapshot must satisfy the safety invariant.
- `quote-meal-plan` handler: input validation, batch with a hidden plan, rate limiting, CORS,
  method handling, and the public-shape test with no cost/flag leak.
- WhatsApp formatting with swaps and discounts. Paystack amount equals the discounted total.
- All cart-order tests unchanged and passing.

pgTAP `017_meal_plan_v2_orders.test.sql`:

- `create_order_atomic` stores the new fields and rejects an inconsistent discount or swap
  data.
- A plan publishes without `price_kobo`. A plan with an unpriced meal can't publish.

### Acceptance criteria

- The safety invariant holds on every order path, with the property test passing.
- No public response contains cost, margin or flag data.
- `npm run verify` passes; database tests pass locally or are listed as unverified.
- `supabase/functions/README.md` documents `quote-meal-plan`.
- Report written to `docs/MEAL-PLANS-CYCLE9.md`, including the full list of new and changed
  error codes.

---

## Meal Plans Cycle 10 — Storefront customer experience

### Goal

Customers see:

- their personalised plan, with any allergen swaps clearly marked;
- a clear block (and the dietitian contact) when a slot can't be made safe;
- a transparent price breakdown: meals total, meal-plan discount, plan price, and delivery
  at checkout.

The browser previews; the server quote and checkout decide.

### Read first

- `docs/MEAL-PLANS-CYCLE8.md`, `docs/MEAL-PLANS-CYCLE9.md`
- `apps/storefront/src/pages/MealPlansPage.jsx`, `MealPlanDetailPage.jsx`, `CheckoutPage.jsx`
- `apps/storefront/src/features/meal-plans/**` (all components, hooks, utils, storage)
- `apps/storefront/src/features/checkout/components/MealPlanCheckoutSection.jsx`,
  `utils/checkoutModel.js`, `api/checkoutApi.js`, `api/mockCheckout.js`
- `apps/storefront/src/features/menu/api/menuApi.js`, `utils/menuModel.js` (the catalog cache)
- `docs/DESIGN.md`; existing UI primitives in `apps/storefront/src/components/ui/`

### Scope

In: storefront code, storefront tests, mocked browser checks.
Out: admin, server, SQL.

### Requirements

#### 10.1 Data

- Add `meal_slots` and `allergens_confirmed` (product and variant) to the public menu query
  and to `menuModel.js` normalisation, so the catalog can be mapped to cycle 8's
  `CatalogProduct`. Add a mapper in `features/meal-plans/utils/`.
- New `api/mealPlanQuoteApi.js` calls `quote-meal-plan` through the Supabase Functions
  client, following `checkoutApi.js`.
- New hook `useMealPlanQuotes(planIds, allergies)` using TanStack Query:
  - key = plan IDs plus allergies, sorted;
  - debounce allergy changes by about 300 ms;
  - keep the previous data visible while refetching;
  - retry once; refetch on window focus.
- Use the mock pattern from `mockCheckout.js` so builds and tests without a backend still
  render.

#### 10.2 Plans list (`MealPlansPage`, `PlanCard`)

- The price comes from the quote with no allergies (one batch call for all visible plans).
- Display: plan price, plus the meals total struck through with "Save ₦X" when the discount
  is above 0. Show a skeleton while loading. If the quote fails, show "Price unavailable" and
  a retry button; never fall back to the old `price_kobo`.
- Remove all reads of `plan.priceKobo` from the storefront.

#### 10.3 Quiz and recommendation (`PlanQuiz`, `PlanRecommendation`)

- Run `substitutePlanMeals` **locally** against the cached catalog for each plan and the
  customer's allergies. Pass `resolution` into `recommendMealPlan`. This preview is instant
  and needs no costs.
- Copy changes: a plan with swaps is "Adjusted for your allergies (N meals swapped)". When
  `allPlansUnresolvable`, show the existing dietitian guidance.

#### 10.4 Plan detail page

- When allergies change, re-quote that plan. Show the local preview immediately; replace it
  with the server quote when it arrives. If they ever differ, the server wins.
- **Schedule (`PlanSchedule`):** swapped meals show the new meal with a "Swapped" badge and
  a secondary line: "Replaces Creamy Chicken · contains dairy". The badge needs a text label,
  not colour alone.
- **Unresolved slots:** a blocking alert at the top of the order panel: "We can't make
  Day 3 breakfast safe for a dairy allergy. Please speak to our dietitian on …". Mark each
  affected slot in the schedule. Disable "Continue to checkout" and explain why next to the
  button.
- **Allergens section:** show the plan's allergens **after** swaps for this customer, and
  state that the selected allergens have been removed.
- **Price card:** Meals total; Meal plan discount (−₦X, Y%); **Plan price**; then "Delivery
  is added at checkout (per day)". Hide the discount line when the discount is 0.
- **Acknowledgement:** remove it for selected allergens. Keep `AllergyGuidance` with the
  acknowledgement tick only when "other allergies" text is present.
- Add a short kitchen cross-contact note near the allergy fields. Keep the copy in
  `storefrontContent.js` or a meal-plan config file, and mark it in the report as needing
  client approval.

#### 10.5 Selection storage and checkout

- Store `quoteSignature` in the meal-plan selection
  (`mealPlanSelectionStorage.js` and its Zod schema). Migrate stored selections without it by
  re-quoting; don't crash on old data.
- `MealPlanCheckoutSection`:
  - fetch a fresh quote on load;
  - show the price breakdown, the swaps summary ("3 meals swapped for your allergies") and
    delivery × days;
  - send `quoteSignature` in the checkout submission (`buildCheckoutSubmission`).
- Error handling:
  - **409 `MEAL_PLAN_QUOTE_CHANGED`:** show "Your plan's meals or price changed" with the
    new breakdown and changed meals, and require the customer to confirm again before
    resubmitting.
  - **422 `MEAL_PLAN_NO_SAFE_ALTERNATIVE`:** explain the problem and link back to the plan
    page.
  - Keep all existing error paths.
- Update FAQ copy about meal plans and allergies in `storefrontContent.js` to match the new
  behaviour (mark it for client approval).

#### 10.6 Accessibility and responsiveness

Price changes and swap results are announced politely (an `aria-live` region). The blocking
alert uses the existing alert pattern. The layout works at mobile widths, matching the rest
of the meal-plan pages.

### Tests (`scripts/verify-meal-plans-cycle10.test.js`)

- The catalog mapper produces valid `CatalogProduct` objects from menu rows, including
  grouped meals.
- Local preview and server quote agree on fixtures (same domain code).
- Price card model: discount hidden at 0; values formatted with `formatKobo`.
- Selection storage: new schema, migration of old data, `quoteSignature` included in the
  checkout submission.
- Checkout model handles `MEAL_PLAN_QUOTE_CHANGED` and `MEAL_PLAN_NO_SAFE_ALTERNATIVE`.
- Recommendation uses `resolution`.

Mocked browser check (`scripts/verify-meal-plans-cycle10-browser.mjs`, modelled on the
cycle 17/18 browser scripts):

- Choose dairy → swapped badges appear and the price updates.
- An unresolvable allergy combination → checkout disabled and the dietitian contact shown.
- A stale-quote 409 at checkout → the reconfirm flow works.
- The list page shows a strike-through price.

### Acceptance criteria

- No storefront code reads `meal_plans.price_kobo` or any cost/margin data.
- `npm run verify` passes. The browser check runs, or the report explains why it couldn't.
- Report written to `docs/MEAL-PLANS-CYCLE10.md`, with screenshots or evidence paths and
  every piece of copy needing client approval listed.

---

## Meal Plans Cycle 11 — Admin visibility

### Goal

Give the client confidence and control. In the admin dashboard she should be able to see:

- what each plan sells for;
- whether it meets her margin;
- which allergies each plan can and can't handle;
- exactly which meals were swapped on each order, so the kitchen prepares the right food.

### Read first

- `docs/MEAL-PLANS-CYCLE7.md` … `CYCLE10.md`
- `apps/admin/src/pages/MealPlansPage.jsx`, `OrderDetailPage.jsx`, `OrdersPage.jsx`,
  `AnalyticsPage.jsx`
- `apps/admin/src/features/meal-plans/**` (`MealPlanCard`, `MealPlanDetailsDialog`,
  `MealPlanScheduleDialog`, `RecommendationPreview`, `mealPlanAdminModel.js`,
  `mealPlansApi.js`)
- `apps/admin/src/features/orders/components/OrderDetailSections.jsx`, `utils/orderUtils.js`,
  `api/ordersApi.js`
- `apps/admin/src/features/analytics/**`,
  `supabase/migrations/20261103000200_meal_plan_sales_analytics.sql`,
  `20261103000300_admin_orders_meal_plan_fields.sql`
- `packages/validation/src/mealPlans.js` (`mealPlanAdminFormSchema`)

### Scope

In: admin UI, admin API/model code, one migration for analytics views, tests.
Out: storefront, Edge Functions, the order engine.

The admin can read costs and settings (RLS from cycle 6), so it computes previews **locally**
with the cycle 8 domain functions. No new endpoint is needed.

### Requirements

#### 11.1 Remove the fixed plan price

- Remove "Plan price (NGN)" from `MealPlanDetailsDialog` and `priceNgn` from
  `mealPlanAdminFormSchema`.
- Update the dialog description to say the price is calculated from the meals and the
  pricing settings.
- Update any publish-requirement messages in `mealPlanAdminModel.js`: price is no longer
  required, but every scheduled meal must be priced (matching cycle 9's publish guard).

#### 11.2 Pricing preview on each plan

Load the catalog, costs and settings once (TanStack Query). On each `MealPlanCard` show,
for the plan with no allergies:

- meals total, discount, **customer price**;
- cost total and margin % at the customer price.

Show warnings from `priceMealPlan` flags in plain language:

- `discount_capped_by_margin` → "Discount reduced to Y% on this plan to keep your X% margin."
- `below_margin_at_full_price` → "Below your minimum margin even at full price. Review meal
  prices or costs."
- `cost_missing` → "N meals have no cost price, so this plan gets no discount." Link to the
  Menu page's "No cost price" filter.
- `min_price_floor_applied` → "Raised to your minimum price per meal."

Also add a compact summary at the top of the page, e.g. "2 of 5 plans need attention".

#### 11.3 Allergen coverage

- In `MealPlanScheduleDialog`, or a new "Allergy check" dialog per plan, let the admin pick
  allergens and see the substituted schedule (same visuals as the storefront: "Swapped",
  "Replaces …") and the price after swaps.
- **Coverage matrix:** a table of plans × each single allergen. Each cell shows "✓ no swaps",
  "N swaps", or "✗ N slots can't be made safe", with an accessible text label. Clicking a
  cell opens the allergy check for that plan and allergen.
- Add a note under the table: unresolved slots usually mean no meal tagged for that slot is
  free of that allergen. Fix it by tagging more meals or adding a suitable meal.
- Keep this logic in `mealPlanAdminModel.js` (pure, testable).

#### 11.4 Orders

- `OrderDetailSections`: for meal-plan orders, each swapped meal line shows "Swapped from
  <name> · <allergens>" prominently. This is what the kitchen reads. Add a price block:
  meals total, plan discount (amount and %), subtotal, delivery, total. Show cost total and
  margin % and any pricing flags, labelled as internal.
- `OrdersList`: a small "Allergy swaps" badge on meal-plan orders with
  `meal_plan_substitution_count > 0`.
- Select the new columns in `ordersApi.js`. Old orders with null fields render exactly as
  before.

#### 11.5 Analytics

- New migration: update `private.meal_plan_sales` (from its newest definition) to include
  total discount given, meals-total value, and the count of orders with swaps. Preserve
  existing columns and the invoker/security pattern.
- Add a "Meal plan discounts given" figure to the analytics page, next to the existing
  meal-plan sales numbers.

### Tests (`scripts/verify-meal-plans-cycle11.test.js`)

- The admin form schema no longer has a price. Publish messages are updated.
- The pricing preview model maps every flag to the right message, and margin % is calculated
  correctly (including zero and missing cost).
- The coverage matrix is correct for fixtures (no swaps, swaps, unresolved) and is
  deterministic.
- Order detail model: swapped lines, price block, and legacy orders with null fields.
- pgTAP `018_meal_plan_v2_analytics.test.sql`: the view returns the new aggregates; the
  existing columns are unchanged; and RLS/privileges match the previous view.

### Acceptance criteria

- The client can see, for every plan, what customers pay and whether it meets her margin,
  and which allergies each plan can't cover.
- Kitchen-facing order detail makes every swap impossible to miss.
- `npm run verify` passes. Report written to `docs/MEAL-PLANS-CYCLE11.md`.

---

## Meal Plans Cycle 12 — Hardening, documentation & release

### Goal

Prove that the whole feature works end to end, close any gaps, update the project
documentation, and produce the release and client data-readiness checklists. Fix defects
found here; **do not add new features**.

### Read first

- All Meal Plan v2 cycle reports (`docs/MEAL-PLANS-CYCLE6.md` … `CYCLE11.md`) and every open
  question they list
- `docs/DEPLOYMENT.md`, `docs/SECURITY.md`, `docs/PUBLIC-VIEW-SECURITY.md`,
  `docs/FEATURE-MATRIX.md`, `docs/FEATURES.md`, `docs/TRACEABILITY.md`,
  `docs/ARCHITECTURE.md`, `docs/PERFORMANCE.md`
- `scripts/verify-cycle18-browser.mjs`, `cycle18-browser-fixtures.mjs`,
  `verify-cycle18-security.test.js`, `verify-public-view-rls.test.js`

### Requirements

#### 12.1 End-to-end mocked browser journey

Write `scripts/verify-meal-plans-v2-browser.mjs`, reusing the Cycle 18 fixture approach, to
cover:

1. Admin sets a 10% discount and 20% margin; tags slots; enters costs.
2. Customer picks a plan, selects dairy, sees swaps and the discounted price, and checks out
   via WhatsApp. The message contains the swaps and the price lines.
3. Same journey via Paystack. The amount initialised equals the discounted total plus
   delivery.
4. Customer with an unresolvable allergy combination cannot check out and sees the dietitian
   contact.
5. Admin changes a meal price mid-journey → the customer gets the 409 reconfirm flow.
6. Admin opens the order and sees the swaps and the price block.

Add an npm script `test:browser:meal-plans-v2`.

#### 12.2 Security review

- Search the storefront bundle output and all public responses for cost/margin fields. Add a
  check to `scripts/verify-cycle18-secrets.mjs`, or a new script, that fails the build if
  `meal_costs`, `cost_kobo`, `min_margin_bps` or `meal_plan_pricing_flags` appear in
  storefront source or build output.
- Extend `verify-public-view-rls.test.js` / security tests so `anon` cannot select
  `meal_costs` or `meal_plan_pricing_settings`, and so the new order columns are not
  publicly readable.
- Confirm `quote-meal-plan` has body-size limits, rate limiting, strict input validation and
  no logging of request bodies.
- Re-run the safety property test from cycles 8 and 9 with a larger case count (≥ 10,000)
  once, and record the result.

#### 12.3 Performance

Measure quote latency with the seeded catalog: a cold call, a warm call, and a 5-plan batch.
If the loader is slow, optimise queries (columns, indexes) without changing results. Record
the figures in `docs/PERFORMANCE.md`.

#### 12.4 Documentation

Update:

- `docs/FEATURES.md` and `docs/FEATURE-MATRIX.md`: add numbered requirements for allergen
  substitution, dynamic pricing, discount, margin protection and admin controls, each mapped
  to tests in `docs/TRACEABILITY.md`.
- `docs/ARCHITECTURE.md`: add the quote flow (browser preview → server quote → checkout
  recompute) and the shared domain engine.
- `docs/DATABASE.md`: the final state of the new tables and columns.
- `docs/DEPLOYMENT.md`: a Meal Plan v2 section, covering:
  - migration order;
  - new function `quote-meal-plan` to deploy;
  - functions to redeploy because shared code changed (`create-whatsapp-order`,
    `initialize-paystack`, `paystack-webhook`, `verify-paystack-payment`; check which import
    the changed shared modules);
  - a post-deploy smoke test;
  - rollback notes (migrations are additive; setting the discount to 0% and margin to 0%
    neutralises pricing rules, but swaps remain active).
- `README.md`: one line pointing to `docs/MEAL-PLAN-V2-CYCLES.md` and the cycle reports.

#### 12.5 Client data-readiness checklist

Write `docs/MEAL-PLAN-V2-CLIENT-CHECKLIST.md` in plain, non-technical language. Before
launch, the client must:

- tag "Can be swapped into" slots on every meal (review the backfilled tags);
- enter cost prices for every meal or option used in plans;
- set the discount, minimum margin and (optionally) minimum price per meal;
- review the Meal Plans page warnings until no plan needs attention;
- review the allergen coverage matrix and decide what to do about any ✗ cells (add or tag
  meals, or accept that those customers are referred to the dietitian);
- approve customer-facing copy (swap wording, cross-contact note, FAQ);
- confirm or change assumptions A1–A11 in `docs/MEAL-PLAN-V2-CYCLES.md`.

#### 12.6 Final verification

Run and record:

- `npm run verify`
- `npm run test:secrets`
- `npm run test:browser:meal-plans-v2`
- `npm run test:browser:cycle18`
- with local Supabase: `npm run db:reset`, `npm run db:test`,
  `npm run test:security:cycle3`

List anything that could not be run, and why.

### Acceptance criteria

- All checks pass, or each failure is explained with a fix or an agreed follow-up.
- No cost or margin data is reachable from the storefront or public endpoints.
- Docs, deployment runbook and client checklist are complete.
- Report written to `docs/MEAL-PLANS-CYCLE12.md` with a clear "ready to release / blocked by"
  statement.
