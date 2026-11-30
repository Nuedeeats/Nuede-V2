# Database migrations

Every Nuede schema change must be represented by an ordered Supabase migration. Dashboard-only schema work is prohibited.

The initial commercial schema is:

```text
20260831000100_create_database_foundation.sql
```

It creates the Cycle 2 relational foundation atomically. After its checkpoint, add a new timestamped migration for every schema change; do not edit migration history that may already have been applied.

Ordered follow-up migrations:

- `20260831000200_enable_auth_and_rls.sql` adds the Cycle 3 Auth-aware grants and RLS policies.
- `20260831000300_audit_admin_catalog_changes.sql` adds the narrow Cycle 4 product audit trigger without changing catalog storage or RLS.
- `20260901000100_complete_catalog_images_variants_addons.sql` completes Cycle 5 catalog/storage rules.
- `20260901000200_enable_storefront_catalog_realtime.sql` and `20260901000300_enable_customization_catalog_realtime.sql` publish the approved live catalog tables.
- `20260903000100_enable_admin_checkout_settings.sql` permits narrowly scoped active-admin checkout-setting updates.
- `20260903000200_create_secure_order_persistence.sql` adds a private collision-safe order-reference sequence and service-role-only atomic order persistence RPC.
- `20260903000300_integrate_paystack_payments.sql` adds provider diagnostics plus service-role-only atomic Paystack order/attempt creation, initialization-failure recording, and idempotent payment/order reconciliation. Existing fulfilment state is never changed.
- `20260903000400_enable_admin_order_management.sql` adds an active-admin-only paginated order-list RPC plus a locked, forward-only fulfilment/cancellation RPC that writes the existing audit log without modifying payment state or historical snapshots.
- `20260903000500_add_first_party_sales_analytics.sql` adds the canonical eligible-sale relation, six private sales aggregates, a focused verified-payment index, and one active-admin date-range analytics RPC.

Later RLS policies, Storage setup, analytics views, and commerce functions do not belong in the immutable Cycle 2 migration.

- `20260904000100_complete_feedback_and_testimonials.sql` supplies the safe published view and trusted feedback/testimonial administration.
- `20260904000200_harden_checkout_method_races.sql` enforces method availability at insertion, restricts payment settings to owner/admin, and attributes/audits changes.
- `20260904000300_complete_launch_analytics.sql` adds order-created activity counts and verified cart/meal-plan sales to the existing guarded analytics RPC.

- `20260904000400_use_invoker_public_views.sql` resolves the two definer-view advisor findings using invoker security, narrow guest column grants, and guest-only RLS policies.
- `20260906000100_enable_owner_order_deletion.sql` adds owner-only order deletion with confirmation and trusted audit metadata.
- `20260906000200_enable_admin_whatsapp_payment_confirmation.sql` adds idempotent admin confirmation for WhatsApp payments.
- `20260906000300_import_menu_macros.sql` imports the 33-item business menu, retains unknown macros as null, supports decimal calories end to end, and exposes new unpriced items as price-pending.
- `20260906000400_audit_admin_product_deletion.sql` makes permanent standard/grouped meal deletion auditable while existing cascades remove variants and assignments and historical order snapshots remain intact.
- `20260909000100_harden_product_seo_slugs.sql` adds product slug length/reserved-route checks and the RLS-protected `product_slug_redirects` history table.
- `20261103000100_create_fixed_meal_plans.sql` (fixed meal plans, Cycle 2) adds `allergens`/`allergens_confirmed` to meals and options, the `meal_plans` and `meal_plan_items` tables with RLS, column-scoped guest reads and active-admin writes, an item validation trigger, a publish guard, the active-admin `save_meal_plan_schedule` RPC, customer goal/allergy columns on `orders` (plan-name check `NOT VALID`; meal-plan date range widened to 1–14 days), the extended `create_order_atomic`, `meal-plans/<uuid>/` image paths, Realtime publication, trusted audit events, and the five hidden plans.
- `20261103000200_meal_plan_sales_analytics.sql` (fixed meal plans, Cycle 3) excludes `meal_plan` orders from `product_sales`, `variant_sales` and `addon_sales`, adds the private `meal_plan_sales` view (verified order total per plan and Lagos sale date), and adds `meal_plan_sales` to `get_admin_sales_analytics` with its active-admin check and Africa/Lagos date rules unchanged.

- `20261103000300_admin_orders_meal_plan_fields.sql` (fixed meal plans, Cycle 4) drops and recreates `list_admin_orders` with the same arguments, guards, filters, search, page cap and grants, adding `meal_plan_name` and `has_allergies` (listed allergens or non-blank "other" text) to its result.

- `20261126000100_harden_payment_integrity.sql` adds refund tracking (`payments.refunded_kobo`, the RLS-protected `payment_refunds` table) and payment-integrity hardening.
- `20261130000100_meal_plan_v2_foundation.sql` (Meal Plan v2, Cycle 6) is additive. It adds:
  - `products.meal_slots`, backfilled from current schedules (the client must review it), with meal-slot edits audited;
  - the admin-only `meal_costs` table (per standard meal or per grouped option; no guest access; not in Realtime);
  - the `meal_plan_pricing_settings` singleton (discount and minimum margin in basis points, optional minimum price per meal);
  - `private.can_manage_meal_plan_pricing()` (owner/admin, assumption A11);
  - trusted audit events;
  - nullable pricing-snapshot columns on `orders` and swap columns on `order_items`, with consistency checks.

  `create_order_atomic` and the publish guard are unchanged.
- `20261130000200_meal_plan_v2_orders.sql` (Meal Plan v2, Cycle 9; release only with cycles 10–12):
  - redefines `create_order_atomic` from its `20261103000100` version to store the pricing snapshot and swap fields, and to reject an inconsistent discount, a swap count that disagrees with the swapped lines, a swap on a cart line, a "swap" to the same meal, or a swap reason the customer never declared;
  - drops `meal_plans_visible_price_required` and comments `meal_plans.price_kobo` as deprecated;
  - redefines `private.meal_plan_publish_problem` (same signature) so a plan no longer needs its own price, but every scheduled meal or option must be priced.
- `20261130000300_meal_plan_v2_admin_visibility.sql` (Meal Plan v2, Cycle 11; release only with cycles 9, 10 and 12). Admin-only reporting; no public object, policy or grant changes:
  - appends `meals_total_kobo`, `discount_kobo` and `orders_with_swaps` to `private.meal_plan_sales` (existing columns, privileges and private-view pattern unchanged);
  - redefines `get_admin_sales_analytics` from its `20261103000200` version, adding those three values to each `meal_plan_sales` entry (no cost or margin data);
  - drops and recreates `list_admin_orders` from its `20261103000300` version with the same arguments, guards, filters and grants, adding `meal_plan_substitution_count` for the Orders list "Allergy swaps" badge.

The complete chain has 27 migrations. The public-view migration passes focused embedded PostgreSQL tests; full Supabase migration/pgTAP and hosted verification are still required. Follow `docs/DEPLOYMENT.md`; only the explicit menu import migration contains production catalog data, while `seed.sql` remains local development data.
