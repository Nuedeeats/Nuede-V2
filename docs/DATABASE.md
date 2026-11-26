# Database rules

## Fixed meal plans (Cycle 2, approved 2 November 2026)

Migration `20261103000100_create_fixed_meal_plans.sql` (21 migrations in the chain) adds:

- **Meal allergens.** `products` and `product_variants` gain `allergens text[]` (a duplicate-free subset of the nine allergen keys, checked through `private.is_unique_key_subset`) and `allergens_confirmed boolean`. The product and variant audit triggers now record allergen changes.
- **`meal_plans`.** Slug (same format and length as products), name, tagline (≤ 120), description (≤ 1,000), image path, nullable `price_kobo`, `duration_days` 1–14, `included_slots` (a non-empty subset of breakfast/lunch/dinner/snack), `goal_keys`, status `available | sold_out | hidden` (default `hidden`), sort order and timestamps. A visible plan must have a price.
- **`meal_plan_items`.** One meal per `(meal_plan_id, day_number, meal_slot)`. The plan cascades; products and options are `ON DELETE RESTRICT`, which raises `23001` (restrict_violation). The trigger `private.validate_meal_plan_item` requires the day to be within the plan's length, the slot to be included, and the option to belong to the meal. Grouped meals must name an option and standard meals must not. Meals of a visible plan cannot be inserted, changed or deleted directly.
- **Publish guard.** `private.guard_meal_plan_publication` rejects showing a plan (insert or change to `available`/`sold_out`, or a price/length/slot change on a visible plan) unless it is priced, every day × slot is filled, and every meal and chosen option has `allergens_confirmed`. It also stops a length or slot change that would strand scheduled meals. Messages are written for the admin UI, for example "Fill every meal before publishing: 14 of 15 filled."
- **`save_meal_plan_schedule(uuid, integer, text[], jsonb)`.** An active-admin `SECURITY DEFINER` RPC. `p_items` is an array of `{day_number, meal_slot, product_id, variant_id}`. It deletes the old items, sets length and slots, and inserts the new items. For a visible plan it then runs the publish check. Everything fails together. It writes one `meal_plan_schedule_replaced` audit row. A transaction-local setting (`nuede.meal_plan_schedule_save`) lets its intermediate steps pass the item and publish guards; PostgREST clients cannot set it.
- **Orders.** `meal_plan_id` (`ON DELETE SET NULL`), `meal_plan_name`, `customer_goal`, `customer_allergies text[]` (default empty), `customer_allergies_other` (trimmed, ≤ 300) and `allergy_acknowledged` (default false). A `NOT VALID` check makes every new meal-plan order carry a plan name. `orders_meal_plan_dates_integrity` now allows 1–14-day plans (end − start between 0 and 13) instead of 2–7. `create_order_atomic` keeps its signature and guards and stores the new fields, defaulting them for callers that omit them.
- **Access.** RLS on both tables. Guests read only customer-facing columns (not timestamps) of `available`/`sold_out` plans and their items; signed-in non-admins see the same rows. Active admins have full read and write access; `service_role` has full access; there are no guest writes.
- **Storage, Realtime, audit.** Admin image uploads may use `meal-plans/<uuid>/`. Both tables are in `supabase_realtime`. Trusted triggers write `meal_plan_created`, `meal_plan_updated`, `meal_plan_status_changed`, `meal_plan_price_changed` and `meal_plan_removed`.
- **Data.** Nuede Lean, Build, Gain, Balance and Nourish are inserted hidden, unpriced, 5 days, breakfast + lunch + dinner, with sort order 10–50 (`on conflict (slug) do nothing`).

`014_fixed_meal_plans.test.sql` covers these rules. Without Docker it was run only against an embedded PostgreSQL replay with a Supabase and pgTAP stand-in, not with `npm run db:test`.

## Fixed meal plans (Cycle 3) analytics

Migration `20261103000200_meal_plan_sales_analytics.sql` (22 migrations in the chain) redefines `private.product_sales`, `private.variant_sales` and `private.addon_sales` with `order_type <> 'meal_plan'`: a fixed plan's price is set by the admin, independent of its meals, so per-meal revenue would be misleading (assumption A7). It adds `private.meal_plan_sales` (Lagos sale date, snapshot `meal_plan_id`, `meal_plan_name` or "Unnamed meal plan", paid orders, revenue) over the unchanged canonical `analytics_eligible_sales`. Plan revenue is the verified order total, the same measure as `order_type_sales`, so the two reconcile. `get_admin_sales_analytics` is redefined from its newest version (`20260904000300`) with one added `meal_plan_sales` field; the active-admin check, date-range validation, Africa/Lagos rules and every existing field are unchanged. Summary and daily `items_sold` still count plan meals. The Edge Function now fills the Cycle 2 order columns for every meal-plan order (`customer_allergies` in the shared allergen order, `customer_allergies_other` trimmed or null); no other schema changed.

`010_cycle16_sales_analytics.test.sql` was updated for the exclusion and the per-plan payload, but Docker was unavailable, so it has not run with `npm run db:test`. The new migration was executed in embedded PostgreSQL (PGlite) against a focused fixture by `scripts/verify-meal-plans-cycle3.test.js`.

## Fixed meal plans (Cycle 4) admin order list

Migration `20261103000300_admin_orders_meal_plan_fields.sql` (23 migrations in the chain) recreates `public.list_admin_orders` from its only definition (`20260903000400`). Adding result columns changes the return type, which `create or replace` cannot do, so the function is dropped and recreated in the same transaction. Its arguments, active-admin check, date-range validation, filters, search (including provider references), newest-first order, 100-row page cap, `SECURITY DEFINER` with an empty search path, and grants (authenticated only) are unchanged. It now also returns:

- `meal_plan_name`, the order's snapshot;
- `has_allergies`, true when `customer_allergies` is non-empty or `customer_allergies_other` has non-blank text.

The catalog delete path maps `23001` (the `ON DELETE RESTRICT` violation from `meal_plan_items`) to "This meal is used in a meal plan. Remove it from the plan first." No other schema changed.

`015_admin_orders_meal_plan_fields.test.sql` covers the new fields, the guards and the page cap. Docker was unavailable, so it has not run with `npm run db:test`. `scripts/verify-meal-plans-cycle4.test.js` replays the migration in embedded PostgreSQL (PGlite) against stand-in tables.

## Fixed meal plans (Cycle 5) storefront reads

No migration. The storefront reads `products.allergens`/`allergens_confirmed` and the same columns on `product_variants` through the existing table-wide guest SELECT grants, and reads published plans through the Cycle 2 column-scoped grants (`meal_plans` customer-facing columns and `meal_plan_items` IDs only, never timestamps). The customer's plan choice and quiz answers stay in browser storage until an order is placed, then live only on the order (assumption A10).

## Cycle 19 product slug history

Migration `20260909000100_harden_product_seo_slugs.sql` retains the existing `products.slug` column and stable product IDs. It adds slug length/reserved-route checks plus the RLS-protected `product_slug_redirects` history table. Trusted database triggers preserve an old slug only when an authorized product update changes it and reject reuse across products. Anonymous redirect reads require the target product and category to remain public. No guest mutation privilege or commerce authority is added. Apply and verify this migration before a production SEO build; local database replay remains environment-dependent.

## Public-view advisor follow-up

The current chain contains 15 migrations through `20260904000400`. The newest migration uses invoker-security public views with column-scoped guest SELECT grants and guest-only RLS. The focused embedded PostgreSQL tests pass; the full Supabase pgTAP suite remains unrun. See [public-view fix](PUBLIC-VIEW-SECURITY.md). The earlier 14-migration record below describes the initial Cycle 18 run.

## Cycle 18 — final hardening, external launch blocked

[Current verification report](CYCLE18.md), [all 212 numbered requirements](FEATURE-MATRIX.md), and [deployment runbook](DEPLOYMENT.md) supersede historical “not begun” statements below. Cycles 0–17 remain accepted. Current hosted schema/function gaps are recorded explicitly and no final launch proof is claimed.

The chain now has 14 migrations through `20260904000300`. Cycle 18 adds an order-insert method check/lock, owner/admin settings policy, server attribution/audit, and two fields on the existing analytics RPC: `order_activity` (created-date total/cancelled/failed counts) and `order_type_sales` (canonical verified sales by cart/meal plan). Money remains integer kobo; business dates remain Africa/Lagos. Existing payment evidence and snapshot tables retain authority. New pgTAP coverage is prepared but has not executed in this environment. `supabase/verification/launch-readiness.sql` provides read-only deployment checks; no development seed belongs in production.


## Cycle 17 content contract

Migration `20260904000100_complete_feedback_and_testimonials.sql` reuses `feedback`, `testimonials`, the existing unique `source_feedback_id` relationship and `admin_audit_log`. It adds content constraints and feedback browsing indexes, narrow anonymous feedback column grants, the `published_testimonials` projection, draft-only creation/publication timestamp enforcement and trusted testimonial auditing. It preserves all existing active owner/admin/editor content permissions.

The public view intentionally uses reviewed postgres ownership and a security barrier to expose exactly four public columns from published rows. Public base-table access is removed; admin access stays under RLS. New length/subject/email checks use `NOT VALID` to preserve historical rows while protecting new writes. No historical feedback is rewritten. See [Cycle 17 contracts and migration notes](CYCLE17.md). Migration replay and the new pgTAP matrix were not run locally because Supabase is unavailable.

## Source of truth

Nuede V2 uses Supabase PostgreSQL as the source of truth for business data. Browser storage is permitted only for explicitly local customer conveniences such as future favorites, carts, and meal plans; it is not a trusted commerce database.

Cycle 2 defines the initial commercial schema in `supabase/migrations/20260831000100_create_database_foundation.sql`. Cycle 3 adds authentication-aware privileges and RLS in `supabase/migrations/20260831000200_enable_auth_and_rls.sql`. Cycle 4 adds database-owned product audit events in `supabase/migrations/20260831000300_audit_admin_catalog_changes.sql` without changing the catalog entity model.

## Schema changes

Every schema change must be represented by an ordered file in `supabase/migrations`. Undocumented dashboard-only schema changes are prohibited. A fresh environment must eventually be reproducible from migrations plus `supabase/seed.sql`.

## Money

Authoritative monetary values are stored as integer kobo. Floating-point values must not be the source of truth for prices, fees, totals, or payment amounts.

Example: NGN 6,500 is stored as `650000` kobo.

## Identifiers and history

- Business entities use stable database identifiers.
- Product and variant identifiers must remain reliable across carts, plans, orders, and analytics.
- Historical order rows snapshot the names, prices, nutrition, add-ons, and quantities that applied at purchase time.
- Menu edits must not rewrite historical orders.

## Naming and data conventions

- PostgreSQL identifiers use descriptive `snake_case` names.
- JavaScript values use `camelCase` at application boundaries.
- Timestamps are stored with timezone awareness and treated as UTC in persistence.
- Required invariants belong in database constraints as well as appropriate runtime validation.
- Archive/visibility/status fields are preferred over destructive deletion when history or relationships matter.

## Cycle 2 entity model

Catalog tables are `categories`, `products`, `product_variants`, `product_addons`, and the required many-to-many `product_addon_assignments` relationship. Delivery and administration use `delivery_zones`, `checkout_settings`, `admin_users`, and `admin_audit_log`. Commerce history uses `orders`, `order_items`, `order_item_addons`, and `payments`. Customer content uses `feedback` and `testimonials`.

## Reproducible local workflow

The project-scoped Supabase CLI and a Docker-compatible runtime rebuild the local database entirely from migrations and deterministic seed data:

```sh
npm run supabase:start
npm run db:reset
npm run db:test
```

Cycle 2 requires no linked or remote Supabase project. Applied migrations are immutable; later changes receive new timestamped files.

## Stable identifiers and seed data

Long-lived entities use PostgreSQL-generated UUID primary keys. Names and slugs are labels, not business identities. `seed.sql` uses fixed UUID literals so its relationships and verification evidence are deterministic. Order-reference generation remains trusted Cycle 12 behavior; Cycle 2 defines unique nonblank storage only.

## Nutrition

Calories, protein, carbohydrates, and fat are nullable fixed-point numeric values with up to two decimal places. Every populated value must be non-negative; null means unknown rather than zero.

Catalog completeness is derived: all four values are complete, some values are partial, and all null values are unavailable. Orders retain a completeness snapshot because later catalog edits must not reinterpret historical nutrition.

## Product and variant states

Products use one constrained state instead of contradictory flags: `available`, `sold_out`, `hidden`, `archived`, `price_pending`, or `unavailable`. Variants use `available`, `sold_out`, `hidden`, or `unavailable`.

Available and sold-out standard products/variants require a price. Hidden and unavailable drafts may remain incomplete. Grouped parents derive orderable price and nutrition from variants and either require explicit selection or reference a default variant belonging to that same parent.

Cycle 5 implements the workflow rule that a grouped product cannot become orderable without a valid orderable variant.

## Checkout-setting invariant

`checkout_settings` is a singleton. A row check prevents Paystack and WhatsApp from both being disabled; a trigger prevents the singleton from being deleted. `updated_by` is nullable so seed/reset never requires a fake admin identity.

## Historical order integrity

Orders snapshot delivery names and fees. Order items snapshot purchased product/variant names, prices, nutrition, quantity, and optional meal-plan schedule. Order-item add-ons snapshot add-on names, prices, and nutrition.

Catalog foreign keys use `SET NULL` where history must survive deletion. Snapshot columns remain authoritative. Populated orders are protected from accidental deletion by restrictive item/payment relationships. Payment and fulfilment statuses are separate, so `paid + preparing` remains valid.

## Delete behavior

- Categories are restricted while products reference them.
- Deliberate product deletion cascades only to live variants and compatibility assignments.
- Catalog and delivery deletion never deletes order snapshots.
- Orders with item/payment history are restricted from deletion.
- Auth-user deletion removes its admin profile; audit actor snapshots remain.
- Checkout settings cannot be deleted.

Archiving or deactivation is preferred over destructive catalog/delivery deletion.

## Cycle 12 atomic order creation

`20260903000200_create_secure_order_persistence.sql` adds `private.order_reference_sequence`, initialized above any existing numeric `NUE-` reference, and `public.create_order_atomic(jsonb, jsonb)`. The sequence is private and concurrency-safe; the unique `orders.order_reference` constraint remains the final collision guard.

The RPC accepts only already validated authoritative snapshots from the Edge Function. It is `SECURITY DEFINER`, uses an empty `search_path`, is executable only by `service_role`, and hard-codes initial `payment_status = 'unpaid'` and `fulfilment_status = 'pending'`. PostgreSQL treats the function call as one transaction, so an item or add-on failure rolls back the order and all earlier children. No payment row is created.

Cycle 13 reuses this exact persistence path for WhatsApp orders and requires no migration. The request's already validated method persists as `whatsapp`; the RPC still supplies `unpaid` and `pending`, and no WhatsApp URL/message column or synthetic payment record is added. Handoff text remains derivable from the permanent order response and purchase-time snapshots.

## Cycle 14 Paystack persistence and reconciliation

`20260903000300_integrate_paystack_payments.sql` extends `payments` only with provider reconciliation evidence: Paystack transaction ID, observed status/amount/currency, a controlled failure code, and last event time. Provider transaction IDs have a partial unique index; the original `(provider, provider_reference)` unique index remains the primary idempotency guard.

`create_paystack_order_atomic` calls the accepted Cycle 12 order persistence RPC and inserts the pending Paystack payment in the same PostgreSQL statement transaction. `record_paystack_initialization_failure_atomic` records a provider-start failure without falsely making an ambiguous transaction terminal or touching fulfilment. `reconcile_paystack_payment_atomic` locks the payment and order, refuses amount/currency mismatches, makes repeated paid notifications a no-op, and updates payment status plus order payment status atomically. All three functions are executable only by `service_role`; RLS and direct client grants are unchanged.

Existing snapshot columns are reused without duplicating the Cycle 2 model. `orders` retains customer/delivery/zone/fee/totals/nutrition and plan dates; `order_items` retains product/variant names, base price, quantity, configured line total/nutrition, and schedule address; `order_item_addons` retains each add-on's purchase-time name, price, and nutrition.

## Updated timestamps

One minimal migration-defined `set_updated_at()` helper is applied only to mutable lifecycle records. Immutable snapshots, feedback, assignments, and audit rows retain creation timestamps without a misleading update lifecycle.

## Security boundary

Cycle 3 enables RLS on all fifteen business tables and replaces project-dependent defaults with explicit `anon`, `authenticated`, and `service_role` grants.

Public predicates are:

- enabled categories;
- products other than `hidden` or `archived`;
- non-hidden variants whose parent is public;
- available add-ons and assignments joining public products to available add-ons;
- active delivery zones;
- published testimonials;
- the two-column `checkout_payment_options` view.

Anonymous feedback insert is the only public table write. Feedback reads, administrator data, orders, item snapshots, payments, audit records, and checkout metadata require an active administrator. Direct client writes to trusted commerce state remain denied.

The private `is_active_admin()` helper reads only the caller's own trusted authorization state. The checkout projection is deliberately privileged but exposes no singleton/admin metadata. Cycle 2 trigger-function execution is revoked from public client roles.

The schema is implemented, not yet verified or accepted. Cycle 2 reset verification was explicitly skipped; a full migration replay and security suite remain required review evidence.

## Cycle 4 catalog persistence

Cycle 4 uses the existing category columns (`name`, `slug`, `is_enabled`, and non-negative `sort_order`) and the existing standard-product columns. No new product state, visibility flag, or money column was added.

Admin product writes continue through the browser-safe anon client under an authenticated active-admin session. RLS authorizes the write; database constraints enforce product type, state, price, and nutrition integrity. Category disablement changes only `categories.is_enabled` and never rewrites or deletes related products.

The Cycle 4 audit trigger records active-admin product creation, general edits, price changes, status changes, archive, and restore operations. It snapshots the authenticated admin identity and relevant old/new values. The trigger is `SECURITY DEFINER` with an empty search path and is not executable as a public RPC. Authenticated clients retain read-only access to `admin_audit_log` and cannot forge audit rows.

## Cycle 15 admin order operations

`20260903000400_enable_admin_order_management.sql` keeps direct order/payment writes denied and adds two narrowly scoped RPCs. `list_admin_orders` authenticates through `private.is_active_admin()`, applies server-side combined filters/search, returns only list projection fields plus the latest provider reference, sorts newest first, caps page size at 100, and includes a windowed total count. Trigram indexes support substring searches on order reference, customer name, phone, and provider reference. Detail reads continue through the existing active-admin RLS policies and select the order graph in one request.

`update_order_fulfilment_status(uuid,text)` derives the actor from `auth.uid()`, locks the order, validates the canonical next step with `private.can_transition_fulfilment_status`, and assigns only `orders.fulfilment_status`. Pending, confirmed, preparing, and ready orders may be cancelled; dispatched, delivered, and cancelled orders are terminal for cancellation. The RPC never accepts an actor ID, touches payment state/provider references, or writes snapshot/totals. Each successful change inserts `order_fulfilment_status_changed` or `order_cancelled` into the existing `admin_audit_log` with the order reference and old/new fulfilment state.

Permanent product deletion remains outside the Cycle 4 field-guide scope. The database relationship behavior is preserved, and archive/restore is the implemented lifecycle path.

## Cycle 16 sales analytics

`20260903000500_add_first_party_sales_analytics.sql` adds one partial payment index, seven private views, and one guarded public RPC. `private.analytics_eligible_sales` recognizes exactly one sale per paid Paystack order when a matching payment is `paid`, `verified`, has a non-null `verified_at`, matches the order total in both expected and provider amount, and records NGN. Refunded orders and payments, failed/pending/unpaid/unverified attempts, amount/currency mismatches, and all current WhatsApp orders are excluded. Fulfilment status is irrelevant to revenue; cancellation is not treated as a refund.

Revenue is `sum(orders.total_kobo)`. Paid Orders is the count of eligible order rows. Average Order Value is integer-kobo `round(revenue / paid_orders)` with zero for an empty population. Items Sold is the sum of `order_items.quantity`, excluding add-ons. Payment evidence is reduced to `min(verified_at)` per order before aggregation, so multiple attempts or successful rows cannot duplicate an order.

Views aggregate by the `Africa/Lagos` date of `payments.verified_at`. RPC inputs are inclusive local dates; their timestamp interpretation is `[p_from 00:00 Africa/Lagos, (p_to + 1) 00:00 Africa/Lagos)`. `daily_sales` contains observed dates while the RPC uses `generate_series` to return safe zero buckets. Product/variant base revenue uses `order_items.unit_base_price_kobo × quantity`; add-on revenue uses `order_item_addons.unit_price_kobo × parent item quantity`; delivery-zone and payment-method totals use the eligible order total. Names and IDs come from purchase-time order snapshots and optional stable foreign keys, never present-day menu prices.

All views remain in the non-exposed `private` schema with privileges revoked. Only `authenticated` can reach `get_admin_sales_analytics`, and the `SECURITY DEFINER` function independently requires `private.is_active_admin()`. The payload exposes aggregate labels, IDs, counts, and money only—never customer identity, contact details, addresses, provider references, or raw payment rows.

## Cycle 5 catalog completion

`20260901000100_complete_catalog_images_variants_addons.sql` configures the public `product-images` bucket with a five-megabyte limit and JPEG, PNG, WebP, and AVIF MIME allowlist. Product and variant rows store bucket-relative object paths. New admin uploads use `products/<product UUID>/<object UUID>.webp` or `variants/<variant UUID>/<object UUID>.webp`.

An available grouped parent must have at least one `available`, priced child. A protected transition trigger rejects hiding, selling out, unpricing, deleting, or moving the final valid child while its parent remains available. A configured default must be an available priced child of the same group and cannot be invalidated or removed until the parent changes its selection configuration.

`reorder_product_variants(uuid, uuid[])` accepts the exact stable child-ID set once and writes normalized sort positions atomically. `replace_product_addon_assignments(uuid, uuid[])` validates an existing product and a unique set of existing global add-ons before atomically replacing compatible relationships. Both functions require an active admin in addition to authenticated execution grants.

Cycle 5 extends trusted trigger-owned auditing to grouped-parent settings, variant lifecycle/price/status/order changes, add-on lifecycle changes, and product/add-on assignment changes. Browser roles still cannot insert audit rows.
