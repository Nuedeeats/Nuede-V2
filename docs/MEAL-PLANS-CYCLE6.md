# Meal Plan v2 — Cycle 6 report: database foundation

Date: 30 November 2026. Cycle 6 was the first Meal Plan v2 cycle, so there were no earlier v2 reports to read.

## What changed

Cycle 6 is one additive migration plus tests, seed data and docs. It changes no JavaScript, Edge Function, `create_order_atomic` or meal-plan publish guard, and customer-visible behaviour is unchanged.

1. **Swap slots on meals.**
   - `products.meal_slots text[] not null default '{}'`, constrained to a duplicate-free subset of breakfast/lunch/dinner/snack. Options inherit their meal's slots.
   - `private.audit_product_change` was redefined from its newest version (`20261103000100`), adding only `meal_slots` to the compared fields.
   - Guests already read `products` and `product_variants` through table-wide SELECT grants (no column grants exist). So `meal_slots` and both `allergens_confirmed` columns are guest-readable with no new grant, and a test proves it.
2. **Backfill.**
   - `private.backfill_product_meal_slots()` adds each meal's currently scheduled slots, in canonical order. It never removes a tag, returns the number of meals changed, is idempotent and cannot be run by clients.
   - The migration runs it once, next to a SQL comment saying the client must review the tags.
   - It is a function rather than an inline `UPDATE` so pgTAP can test the same statement. On a fresh local reset `meal_plan_items` is empty when migrations run, so the migration-time call changes nothing there.
3. **`meal_costs` (admin-only).**
   - Columns: `product_id` or `variant_id` (exactly one), `cost_kobo bigint ≥ 0`, `updated_at`, `updated_by`.
   - Partial unique indexes allow one cost per meal and one per option. Meal and option deletes cascade.
   - A trigger rejects costs on grouped meals.
   - RLS is on and guests have no privileges at all. Active admins (owner, admin, editor) read. Owners and admins insert, update and delete.
   - Narrow column grants: `cost_kobo` is the only updatable column, so a row can't be moved to another meal. `updated_by` is trigger-set, so it can't be forged.
   - Not in Realtime. Audited as `meal_cost_set`, `meal_cost_changed` and `meal_cost_removed`.
4. **`meal_plan_pricing_settings` singleton.**
   - Columns: `discount_bps` 0–5000, `min_margin_bps` 0–9000, `min_price_per_meal_kobo` (null or ≥ 0), `updated_at`, `updated_by`.
   - The row is inserted by the migration with every rule off, and a trigger blocks deletion.
   - RLS: active admins read; owners and admins update the three rule columns only. No guest access, not in Realtime.
   - Audited as `meal_plan_pricing_changed` with previous and new values.
5. **`private.can_manage_meal_plan_pricing()`** isolates A11. Today it allows the same roles as `private.can_manage_checkout_settings()` (active owner or admin), but it is its own function so the rule can change without touching checkout settings.
6. **Order snapshot fields** on `orders`:
   - `meal_plan_meals_total_kobo`, `meal_plan_discount_kobo`, `meal_plan_discount_bps_applied`, `meal_plan_cost_total_kobo`, `meal_plan_pricing_flags` and `meal_plan_substitution_count`.
   - Checks: values are non-negative (bps 0–10000), flags are a subset of the four keys, cart orders carry none of these fields, the snapshot is all-or-nothing, discount = meals total − subtotal, and `cost_missing` implies a null cost total.
7. **Swap fields** on `order_items`:
   - `replaced_product_id` and `replaced_variant_id` (both `ON DELETE SET NULL`, indexed), `replaced_product_name`, `replaced_variant_name`, and `substitution_allergens` (allergen-key subset).
   - Checks: a replaced id needs its name, names are never blank, a replaced option needs a replaced meal, swap allergens appear only on swapped lines, and only scheduled lines can be swapped.
8. **Local seed.**
   - Swap slots on seeded meals; Sauteed Seasonal Greens is deliberately untagged.
   - Costs for 6 of 10 meals and options. Garden Vegetable Bowl (available), Chef Seasonal Plate, Sauteed Seasonal Greens and the Potatoes option have none, so the missing-cost path is testable.
   - Pricing settings 1000 / 2000 / null (10% discount, 20% margin, no minimum price).

### Design decisions worth reviewing

- **Validated constraints rather than `NOT VALID`.** Every existing order row has nulls and empty arrays in the new columns, so every new check holds today. `NOT VALID` would only weaken them.
- **`substitution_allergens` is one-directional.** It must be empty on lines that weren't swapped, but a swapped line may list no allergen. Cycle 8 swaps out meals whose allergen list is unconfirmed (`reason: 'unconfirmed'`), and those have no specific allergen to name. Requiring a non-empty list would block that case in Cycle 9.
- **Pricing snapshot is all-or-nothing.** Meals total, discount, applied bps and swap count are either all set or all null. This is slightly stronger than the spec (which only states discount = total − subtotal) and keeps a partial Cycle 9 write from passing.
- **Editors can read but not change costs and pricing.** This follows the `checkout_settings` pattern of read for any active admin and write for owner/admin. See the open questions.

## Files touched

| File | Change |
|---|---|
| `supabase/migrations/20261130000100_meal_plan_v2_foundation.sql` | New migration (everything above). |
| `supabase/tests/database/016_meal_plan_v2_foundation.test.sql` | New pgTAP suite, 140 assertions. |
| `supabase/tests/database/004_auth_rls_security.test.sql` | RLS table count 18 → 21 and policy count 58 → 65. See the note under Tests. |
| `supabase/seed.sql` | Meal slots, cost rows, pricing settings. |
| `docs/DATABASE.md` | New "Meal Plan v2 (Cycle 6)" section documenting every new table and column. |
| `supabase/migrations/README.md` | Entries for `20261126000100` (it was missing) and the new migration; chain count 23 → 25. |
| `docs/MEAL-PLANS-CYCLE6.md` | This report. |

Note: `.gitignore` ignores `docs/*` except files already tracked. This report and `docs/MEAL-PLAN-V2-CYCLES.md` are therefore **not tracked by git** unless force-added.

## Migrations

- `20261130000100_meal_plan_v2_foundation.sql`, the only new file. No existing migration was edited.

## New or changed error codes

There are no new `OrderError` codes and no application error mapping changed. These are the new database errors, all SQLSTATE `23514` unless noted:

- `meal_costs_grouped_product_forbidden`: "Grouped meals are costed per option. Enter a cost for each option instead."
- `meal_plan_pricing_settings_singleton_required`: "The meal-plan pricing settings cannot be deleted."
- Check constraints:
  - `products_meal_slots_allowed`;
  - `meal_costs_exactly_one_target` and `meal_costs_cost_nonnegative`;
  - `meal_plan_pricing_settings_discount_range`, `_margin_range`, `_min_price_nonnegative` and `_singleton_key`;
  - `orders_meal_plan_pricing_flags_allowed`, `_pricing_nonnegative`, `_pricing_only_on_plans`, `_pricing_complete`, `_discount_integrity` and `_cost_missing_integrity`;
  - `order_items_replaced_names_not_blank`, `_replaced_product_name_required`, `_replaced_variant_name_required`, `_replaced_variant_requires_product`, `_substitution_allergens_allowed`, `_substitution_allergens_on_swaps_only` and `_substitution_scheduled`.
- `23505` from the unique indexes `meal_costs_product_unique_idx` and `meal_costs_variant_unique_idx`.
- New audit actions: `meal_cost_set`, `meal_cost_changed`, `meal_cost_removed` and `meal_plan_pricing_changed`. Meal-slot edits use the existing `product_updated` / `grouped_product_updated`.

The Cycle 7 admin UI will need friendly copy for the grouped-cost and unique-cost errors.

## Tests and results

| Command | Result |
|---|---|
| `npm run lint` (via `npm run verify`) | **PASS** |
| `npm test` (via `npm run verify`) | **PASS**: 319 tests, 0 failures |
| `npm run build` (via `npm run verify`) | **PASS**: storefront and admin |
| `npm run test:seo` (last step of `npm run verify`) | **FAIL, pre-existing, not caused by this cycle**: `meal plans page links to nuede-lean`. The same assertion fails on a clean checkout of HEAD (`859d231`), built and checked in a separate worktree. This cycle changed no file the build or the check reads. The build prerenders published plans from live data and the sitemap lists `nuede-lean`, but the `/meal-plans` page (now "coming soon") doesn't link to it. So `npm run verify` as a whole **does not pass**. |
| `npm run db:reset`, `npm run db:test`, `npm run test:security:cycle3` | **NOT RUN**: Docker isn't installed in this environment, so local Supabase can't start. These are still required before release. |

**Substitute evidence (not a replacement for `db:test`).** I used a scratch harness that is not committed. It replays all 25 migrations and `seed.sql` in embedded PostgreSQL (PGlite 0.5.8 with pgcrypto and pg_trgm), with stand-ins for Supabase (roles, `auth.uid()`, `auth.users`, storage tables, `supabase_realtime`) and the pgTAP functions the suites use. Results:

- `016_meal_plan_v2_foundation.test.sql`: **140/140 ok**. A deliberately broken copy (discount 4999 expected to fail) was reported as a failure, so the harness does detect failures.
- `002`, `003`, `005`, `006`, `007`, `008`, `009`, `012`, `013`, `014`: all ok. `005` covers product auditing (which I redefined) and `007`/`008` cover the order engine.
- `004`: 33/34 after the count update. The remaining failure, "anon sees only public add-on assignments (have 6, want 3)", is identical with and without this migration, so it is a harness or pre-existing issue.
- `001`: "Cycle 2 does not enable RLS before Cycle 3" fails identically with and without this migration. It can't hold after a full chain replay.
- `010`, `011`, `015`: errors identical before and after this migration. `010` and `011` are harness limitations. `015` raises `orders_customer_allergies_other_valid` on an order insert, which may be a real problem in that test file; it is worth checking when Docker is available.

**`004` count update.** The test hard-codes the number of RLS tables and policies. At HEAD it already expected 18 and 58, while the chain had 19 and 59: `20261126000100_harden_payment_integrity.sql` added `payment_refunds` without updating the test. This cycle adds 2 tables and 6 policies, so I set the expected values to the true totals, 21 and 65, and named every table in the description. This also fixes the pre-existing drift.

**Safety invariant.** This cycle doesn't touch the order path (`create_order_atomic`, Edge Functions), so there is no new order-creation test. The schema supports the invariant: swap fields exist only on scheduled lines and record the forcing allergens. Cycle 9 enforces it.

## Not verified

- `npm run db:reset && npm run db:test && npm run test:security:cycle3` against real local Supabase (no Docker).
- Behaviour on the hosted database: in particular, how many meals the migration-time backfill tags there, and the Realtime publication (checked only in the stand-in).
- `npm run verify` as a whole, because of the pre-existing `test:seo` failure above.

## Assumptions relied on (A1–A11)

All remain **unconfirmed with the client**. These are the ones this cycle's schema depends on:

- **A1**: `meal_slots` exists for the "another meal tagged for the same slot" swap rule.
- **A4**: margin = (price − cost) ÷ price, in the `min_margin_bps` comment and its 0–9000 range.
- **A5, A6, A7**: the pricing flags `discount_capped_by_margin`, `below_margin_at_full_price` and `cost_missing`. `cost_missing` implies a null cost total.
- **A8**: `discount_bps` is capped at 5000 (50%).
- **A10**: swaps are for allergens only, hence `substitution_allergens` and the scheduled-line-only rule.
- **A11**: writes are limited to owner/admin through `private.can_manage_meal_plan_pricing()`.

Not used by this cycle: A2, A3, A9.

## Open questions

1. **Should editors see cost prices and pricing settings?** They currently can read both, following the `checkout_settings` read rule, but cannot change them. If costs should be owner/admin-only to read as well, the change is one select policy per table.
2. **Product type changes.** The grouped-cost guard runs when a cost row is written. If a standard meal that already has a cost is later turned into a grouped meal, its meal-level cost row stays. Cycles 8 and 9 should ignore meal-level costs for grouped meals; alternatively, a products trigger could delete or reject it. Which do you prefer?
3. **Backfilled slot tags** on the hosted database are only inferred from current plan schedules. The client must review every meal's "Can be swapped into" slots in Cycle 7's UI before swaps go live.
4. **Pre-existing failures, outside this cycle's scope:**
   - the `test:seo` meal-plans link check;
   - the possible `015` fixture issue;
   - the `001` RLS-before-Cycle-3 assertion.

   Do you want any of these handled before Cycle 7?
5. **Untracked docs.** Should `docs/MEAL-PLAN-V2-CYCLES.md` and the cycle reports be force-added to git? The cycles doc asks for it to be committed, but `docs/*` is ignored.
