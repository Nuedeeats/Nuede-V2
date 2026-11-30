-- Meal Plan v2, Cycle 6: database foundation (additive only).
-- Adds meal slot eligibility on meals, admin-only cost prices, the meal-plan
-- pricing settings singleton and the order snapshot fields that later cycles
-- fill. Nothing here changes what customers see or how orders are created:
-- create_order_atomic and the meal-plan publish guard are unchanged (Cycle 9).
--
-- Keys must match packages/validation/src/mealPlans.js:
--   allergens: peanut, tree_nut, dairy, egg, fish, shellfish, gluten, soy, sesame
--   slots:     breakfast, lunch, dinner, snack
-- Money is integer kobo (bigint); percentages are integer basis points
-- (1% = 100 bps). Cost prices and margin data never reach guests.

-- ---------------------------------------------------------------------------
-- 1. Meal slot eligibility on meals.
-- ---------------------------------------------------------------------------
alter table public.products
  add column meal_slots text[] not null default '{}',
  add constraint products_meal_slots_allowed check (private.is_unique_key_subset(
    meal_slots,
    array['breakfast', 'lunch', 'dinner', 'snack']
  ));

comment on column public.products.meal_slots is
  'Meal-plan slots this meal may be swapped into when a customer''s allergies require a substitute. Options inherit their meal''s slots. Empty means never used as a substitute.';

-- Guests and signed-in users read products through the table-wide SELECT grant
-- in 20260831000200_enable_auth_and_rls.sql (no column-level grants), so
-- meal_slots, products.allergens_confirmed and
-- product_variants.allergens_confirmed are readable exactly like allergens.
-- No extra grant is needed.

-- Redefined from its newest version (20261103000100_create_fixed_meal_plans.sql);
-- the only change is meal_slots in the compared field list.
create or replace function private.audit_product_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
begin
  if actor_id is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select email into actor_email
  from public.admin_users
  where id = actor_id and is_active and role in ('owner', 'admin', 'editor');

  if actor_email is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, new_values
    ) values (
      actor_id, actor_email,
      case when new.product_type = 'grouped' then 'grouped_product_created' else 'product_created' end,
      'product', new.id, to_jsonb(new) - 'created_at' - 'updated_at'
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values
    ) values (
      actor_id, actor_email,
      case when old.product_type = 'grouped' then 'grouped_product_removed' else 'product_removed' end,
      'product', old.id, to_jsonb(old) - 'created_at' - 'updated_at'
    );
    return old;
  end if;

  if old.price_kobo is distinct from new.price_kobo then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'product_price_changed', 'product', new.id,
      jsonb_build_object('price_kobo', old.price_kobo),
      jsonb_build_object('price_kobo', new.price_kobo)
    );
  end if;

  if old.status is distinct from new.status then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email,
      case
        when new.status = 'archived' then 'product_archived'
        when old.status = 'archived' then 'product_restored'
        else 'product_status_changed'
      end,
      'product', new.id,
      jsonb_build_object('status', old.status),
      jsonb_build_object('status', new.status)
    );
  end if;

  if row(
    old.category_id, old.product_type, old.name, old.slug, old.description,
    old.calories, old.protein_g, old.carbohydrates_g, old.fat_g,
    old.image_path, old.requires_variant_selection, old.default_variant_id,
    old.allergens, old.allergens_confirmed, old.meal_slots
  ) is distinct from row(
    new.category_id, new.product_type, new.name, new.slug, new.description,
    new.calories, new.protein_g, new.carbohydrates_g, new.fat_g,
    new.image_path, new.requires_variant_selection, new.default_variant_id,
    new.allergens, new.allergens_confirmed, new.meal_slots
  ) then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email,
      case when new.product_type = 'grouped' then 'grouped_product_updated' else 'product_updated' end,
      'product', new.id,
      to_jsonb(old) - 'created_at' - 'updated_at' - 'price_kobo' - 'status',
      to_jsonb(new) - 'created_at' - 'updated_at' - 'price_kobo' - 'status'
    );
  end if;

  return new;
end;
$$;

alter function private.audit_product_change() owner to postgres;
revoke all on function private.audit_product_change() from public, anon, authenticated;

comment on function private.audit_product_change() is
  'Writes trusted product create, edit (including allergens and meal slots), price, status, archive, restore, and permanent-deletion audit events for active admins.';

-- Backfill: tag each meal with the slots it is already scheduled in. It only
-- adds slots (never removes an admin's tags), returns the number of meals
-- changed, and is safe to run again. Kept as a function so the database tests
-- can exercise the same statement the migration runs.
create or replace function private.backfill_product_meal_slots()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  changed integer;
begin
  with scheduled as (
    select item.product_id, array_agg(distinct item.meal_slot) as slots
    from public.meal_plan_items as item
    group by item.product_id
  ),
  merged as (
    select
      product.id,
      array(
        select slot
        from unnest(product.meal_slots || scheduled.slots) as slot
        group by slot
        order by array_position(array['breakfast', 'lunch', 'dinner', 'snack'], slot)
      ) as slots
    from public.products as product
    join scheduled on scheduled.product_id = product.id
  )
  update public.products as product
  set meal_slots = merged.slots
  from merged
  where merged.id = product.id
    and product.meal_slots is distinct from merged.slots;

  get diagnostics changed = row_count;
  return changed;
end;
$$;

alter function private.backfill_product_meal_slots() owner to postgres;
revoke all on function private.backfill_product_meal_slots() from public, anon, authenticated;

comment on function private.backfill_product_meal_slots() is
  'Adds to products.meal_slots every slot the meal is scheduled in across meal_plan_items. Returns the number of meals changed.';

-- CLIENT REVIEW REQUIRED: these tags are inferred from the current plan
-- schedules only. The client must review every meal's "Can be swapped into"
-- slots in the admin before allergen swaps go live (Cycles 9-12).
select private.backfill_product_meal_slots();

-- ---------------------------------------------------------------------------
-- 2. Who may change cost prices and pricing settings (assumption A11).
-- Today this is the same set of roles that can change checkout settings
-- (private.can_manage_checkout_settings: active owner or admin). It is kept as
-- its own function so the rule can change without touching checkout settings.
-- Reading is open to every active admin, as for checkout_settings.
-- ---------------------------------------------------------------------------
create or replace function private.can_manage_meal_plan_pricing()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users
    where id = (select auth.uid()) and is_active and role in ('owner', 'admin')
  );
$$;

alter function private.can_manage_meal_plan_pricing() owner to postgres;
revoke all on function private.can_manage_meal_plan_pricing() from public, anon, authenticated;
grant execute on function private.can_manage_meal_plan_pricing() to authenticated;

comment on function private.can_manage_meal_plan_pricing() is
  'Assumption A11: active owners and admins may change meal cost prices and meal-plan pricing settings, matching checkout settings.';

-- Attribute changes to the authenticated admin, never a supplied UUID. A
-- caller without an admin record (backend, migration, seed) records null.
create or replace function private.attribute_meal_plan_pricing_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_by := (
    select admin_user.id from public.admin_users as admin_user
    where admin_user.id = (select auth.uid())
  );
  return new;
end;
$$;

alter function private.attribute_meal_plan_pricing_change() owner to postgres;
revoke all on function private.attribute_meal_plan_pricing_change() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Cost prices (admin-only). Standard meals are costed per meal, grouped
-- meals per option, matching how they are priced.
-- ---------------------------------------------------------------------------
create table public.meal_costs (
  id uuid primary key default gen_random_uuid(),
  product_id uuid,
  variant_id uuid,
  cost_kobo bigint not null,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint meal_costs_product_fk
    foreign key (product_id) references public.products(id) on delete cascade,
  constraint meal_costs_variant_fk
    foreign key (variant_id) references public.product_variants(id) on delete cascade,
  constraint meal_costs_updated_by_fk
    foreign key (updated_by) references public.admin_users(id) on delete set null,
  constraint meal_costs_exactly_one_target check (num_nonnulls(product_id, variant_id) = 1),
  constraint meal_costs_cost_nonnegative check (cost_kobo >= 0)
);

create unique index meal_costs_product_unique_idx
  on public.meal_costs (product_id) where product_id is not null;
create unique index meal_costs_variant_unique_idx
  on public.meal_costs (variant_id) where variant_id is not null;
create index meal_costs_updated_by_idx
  on public.meal_costs (updated_by) where updated_by is not null;

comment on table public.meal_costs is
  'Admin-only cost price per standard meal or per grouped-meal option, in integer kobo. Never exposed to guests, public views, Realtime or Edge Function responses.';

create or replace function private.validate_meal_cost_target()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.product_id is not null and exists (
    select 1 from public.products as product
    where product.id = new.product_id and product.product_type = 'grouped'
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'meal_costs_grouped_product_forbidden',
      message = 'Grouped meals are costed per option. Enter a cost for each option instead.';
  end if;
  return new;
end;
$$;

alter function private.validate_meal_cost_target() owner to postgres;
revoke all on function private.validate_meal_cost_target() from public, anon, authenticated;

create trigger meal_costs_validate_target
before insert or update of product_id, variant_id on public.meal_costs
for each row execute function private.validate_meal_cost_target();

create trigger meal_costs_attribute_change
before insert or update on public.meal_costs
for each row execute function private.attribute_meal_plan_pricing_change();

create trigger meal_costs_set_updated_at
before update on public.meal_costs
for each row execute function public.set_updated_at();

create or replace function private.audit_meal_cost_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
begin
  if actor_id is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select email into actor_email
  from public.admin_users
  where id = actor_id and is_active and role in ('owner', 'admin', 'editor');

  if actor_email is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, new_values
    ) values (
      actor_id, actor_email, 'meal_cost_set', 'meal_cost', new.id,
      jsonb_build_object('product_id', new.product_id, 'variant_id', new.variant_id, 'cost_kobo', new.cost_kobo)
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values
    ) values (
      actor_id, actor_email, 'meal_cost_removed', 'meal_cost', old.id,
      jsonb_build_object('product_id', old.product_id, 'variant_id', old.variant_id, 'cost_kobo', old.cost_kobo)
    );
    return old;
  end if;

  if row(old.product_id, old.variant_id, old.cost_kobo)
    is distinct from row(new.product_id, new.variant_id, new.cost_kobo) then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'meal_cost_changed', 'meal_cost', new.id,
      jsonb_build_object('product_id', old.product_id, 'variant_id', old.variant_id, 'cost_kobo', old.cost_kobo),
      jsonb_build_object('product_id', new.product_id, 'variant_id', new.variant_id, 'cost_kobo', new.cost_kobo)
    );
  end if;

  return new;
end;
$$;

alter function private.audit_meal_cost_change() owner to postgres;
revoke all on function private.audit_meal_cost_change() from public, anon, authenticated;

create trigger meal_costs_write_audit
after insert or update or delete on public.meal_costs
for each row execute function private.audit_meal_cost_change();

comment on function private.audit_meal_cost_change() is
  'Writes trusted meal_cost_set, meal_cost_changed and meal_cost_removed events for active admins.';

-- Access: no guest privilege at all. Active admins read; owners/admins write
-- (A11). Only the cost and its target can be written; attribution and
-- timestamps are set by triggers.
alter table public.meal_costs enable row level security;

revoke all privileges on table public.meal_costs from public, anon, authenticated;
grant all privileges on table public.meal_costs to service_role;
grant select, delete on table public.meal_costs to authenticated;
grant insert (product_id, variant_id, cost_kobo) on table public.meal_costs to authenticated;
grant update (cost_kobo) on table public.meal_costs to authenticated;

create policy meal_costs_active_admin_select on public.meal_costs
for select to authenticated using ((select private.is_active_admin()));
create policy meal_costs_pricing_manager_insert on public.meal_costs
for insert to authenticated with check ((select private.can_manage_meal_plan_pricing()));
create policy meal_costs_pricing_manager_update on public.meal_costs
for update to authenticated
using ((select private.can_manage_meal_plan_pricing()))
with check ((select private.can_manage_meal_plan_pricing()));
create policy meal_costs_pricing_manager_delete on public.meal_costs
for delete to authenticated using ((select private.can_manage_meal_plan_pricing()));

-- Deliberately not added to the supabase_realtime publication.

-- ---------------------------------------------------------------------------
-- 4. Meal-plan pricing settings (singleton, modelled on checkout_settings).
-- ---------------------------------------------------------------------------
create table public.meal_plan_pricing_settings (
  id boolean primary key default true,
  discount_bps integer not null default 0,
  min_margin_bps integer not null default 0,
  min_price_per_meal_kobo bigint,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint meal_plan_pricing_settings_singleton_key check (id),
  -- Assumption A8: the meal-plan discount is at most 50%.
  constraint meal_plan_pricing_settings_discount_range check (discount_bps between 0 and 5000),
  constraint meal_plan_pricing_settings_margin_range check (min_margin_bps between 0 and 9000),
  constraint meal_plan_pricing_settings_min_price_nonnegative
    check (min_price_per_meal_kobo is null or min_price_per_meal_kobo >= 0),
  constraint meal_plan_pricing_settings_updated_by_fk
    foreign key (updated_by) references public.admin_users(id) on delete set null
);

create index meal_plan_pricing_settings_updated_by_idx
  on public.meal_plan_pricing_settings (updated_by);

comment on table public.meal_plan_pricing_settings is
  'Admin-only meal-plan pricing rules: discount and minimum margin in basis points, optional minimum price per meal in kobo. Exactly one row.';
comment on column public.meal_plan_pricing_settings.discount_bps is
  'Meal-plan discount off the sum of meal prices, in basis points (0-5000).';
comment on column public.meal_plan_pricing_settings.min_margin_bps is
  'Minimum margin, (price - cost) / price, in basis points (0-9000). 0 means off.';
comment on column public.meal_plan_pricing_settings.min_price_per_meal_kobo is
  'Optional minimum plan price per scheduled meal, in kobo. Null means off.';

insert into public.meal_plan_pricing_settings (id) values (true)
on conflict (id) do nothing;

create or replace function private.prevent_meal_plan_pricing_settings_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using
    errcode = '23514',
    constraint = 'meal_plan_pricing_settings_singleton_required',
    message = 'The meal-plan pricing settings cannot be deleted.';
end;
$$;

alter function private.prevent_meal_plan_pricing_settings_delete() owner to postgres;
revoke all on function private.prevent_meal_plan_pricing_settings_delete() from public, anon, authenticated;

create trigger meal_plan_pricing_settings_prevent_delete
before delete on public.meal_plan_pricing_settings
for each row execute function private.prevent_meal_plan_pricing_settings_delete();

create trigger meal_plan_pricing_settings_attribute_change
before update on public.meal_plan_pricing_settings
for each row execute function private.attribute_meal_plan_pricing_change();

create trigger meal_plan_pricing_settings_set_updated_at
before update on public.meal_plan_pricing_settings
for each row execute function public.set_updated_at();

create or replace function private.audit_meal_plan_pricing_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
begin
  if row(old.discount_bps, old.min_margin_bps, old.min_price_per_meal_kobo)
    is not distinct from row(new.discount_bps, new.min_margin_bps, new.min_price_per_meal_kobo) then
    return new;
  end if;

  if actor_id is null then return new; end if;

  select email into actor_email
  from public.admin_users
  where id = actor_id and is_active and role in ('owner', 'admin', 'editor');

  if actor_email is null then return new; end if;

  insert into public.admin_audit_log (
    admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
  ) values (
    actor_id, actor_email, 'meal_plan_pricing_changed', 'meal_plan_pricing_settings', null,
    jsonb_build_object(
      'discount_bps', old.discount_bps,
      'min_margin_bps', old.min_margin_bps,
      'min_price_per_meal_kobo', old.min_price_per_meal_kobo
    ),
    jsonb_build_object(
      'discount_bps', new.discount_bps,
      'min_margin_bps', new.min_margin_bps,
      'min_price_per_meal_kobo', new.min_price_per_meal_kobo
    )
  );
  return new;
end;
$$;

alter function private.audit_meal_plan_pricing_change() owner to postgres;
revoke all on function private.audit_meal_plan_pricing_change() from public, anon, authenticated;

create trigger meal_plan_pricing_settings_write_audit
after update on public.meal_plan_pricing_settings
for each row execute function private.audit_meal_plan_pricing_change();

comment on function private.audit_meal_plan_pricing_change() is
  'Writes a trusted meal_plan_pricing_changed event with previous and new values for active admins.';

-- Access: no guest privilege. Active admins read; owners/admins update the
-- three rule columns (A11). Nobody but the backend inserts or deletes.
alter table public.meal_plan_pricing_settings enable row level security;

revoke all privileges on table public.meal_plan_pricing_settings from public, anon, authenticated;
grant all privileges on table public.meal_plan_pricing_settings to service_role;
grant select on table public.meal_plan_pricing_settings to authenticated;
grant update (discount_bps, min_margin_bps, min_price_per_meal_kobo)
  on table public.meal_plan_pricing_settings to authenticated;

create policy meal_plan_pricing_settings_active_admin_select on public.meal_plan_pricing_settings
for select to authenticated using ((select private.is_active_admin()));
create policy meal_plan_pricing_settings_pricing_manager_update on public.meal_plan_pricing_settings
for update to authenticated
using ((select private.can_manage_meal_plan_pricing()))
with check ((select private.can_manage_meal_plan_pricing()));

-- Deliberately not added to the supabase_realtime publication.

-- ---------------------------------------------------------------------------
-- 5. Order snapshot fields. Historical rows keep nulls and empty arrays.
-- Every existing row satisfies the new checks (all new values are null or
-- empty), so they are validated normally rather than NOT VALID.
-- ---------------------------------------------------------------------------
alter table public.orders
  add column meal_plan_meals_total_kobo bigint,
  add column meal_plan_discount_kobo bigint,
  add column meal_plan_discount_bps_applied integer,
  add column meal_plan_cost_total_kobo bigint,
  add column meal_plan_pricing_flags text[] not null default '{}',
  add column meal_plan_substitution_count integer,
  add constraint orders_meal_plan_pricing_flags_allowed check (private.is_unique_key_subset(
    meal_plan_pricing_flags,
    array['discount_capped_by_margin', 'min_price_floor_applied', 'below_margin_at_full_price', 'cost_missing']
  )),
  add constraint orders_meal_plan_pricing_nonnegative check (
    (meal_plan_meals_total_kobo is null or meal_plan_meals_total_kobo >= 0)
    and (meal_plan_discount_kobo is null or meal_plan_discount_kobo >= 0)
    and (meal_plan_discount_bps_applied is null or meal_plan_discount_bps_applied between 0 and 10000)
    and (meal_plan_cost_total_kobo is null or meal_plan_cost_total_kobo >= 0)
    and (meal_plan_substitution_count is null or meal_plan_substitution_count >= 0)
  ),
  add constraint orders_meal_plan_pricing_only_on_plans check (
    order_type = 'meal_plan'
    or (
      meal_plan_meals_total_kobo is null
      and meal_plan_discount_kobo is null
      and meal_plan_discount_bps_applied is null
      and meal_plan_cost_total_kobo is null
      and cardinality(meal_plan_pricing_flags) = 0
      and meal_plan_substitution_count is null
    )
  ),
  -- The snapshot is all-or-nothing: either a historical (pre-v2) order with no
  -- pricing breakdown, or a full breakdown. Cost total may be null (missing cost).
  add constraint orders_meal_plan_pricing_complete check (
    (
      meal_plan_meals_total_kobo is null
      and meal_plan_discount_kobo is null
      and meal_plan_discount_bps_applied is null
      and meal_plan_cost_total_kobo is null
      and cardinality(meal_plan_pricing_flags) = 0
      and meal_plan_substitution_count is null
    )
    or (
      meal_plan_meals_total_kobo is not null
      and meal_plan_discount_kobo is not null
      and meal_plan_discount_bps_applied is not null
      and meal_plan_substitution_count is not null
    )
  ),
  add constraint orders_meal_plan_discount_integrity check (
    meal_plan_meals_total_kobo is null
    or meal_plan_discount_kobo = meal_plan_meals_total_kobo - subtotal_kobo
  ),
  add constraint orders_meal_plan_cost_missing_integrity check (
    not ('cost_missing' = any(meal_plan_pricing_flags))
    or meal_plan_cost_total_kobo is null
  );

comment on column public.orders.meal_plan_meals_total_kobo is
  'Meal Plan v2 snapshot: sum of the scheduled (possibly swapped) meal prices before the discount. Null for cart and pre-v2 orders.';
comment on column public.orders.meal_plan_discount_kobo is
  'Meal Plan v2 snapshot: meals total minus subtotal_kobo.';
comment on column public.orders.meal_plan_discount_bps_applied is
  'Meal Plan v2 snapshot: discount actually applied, in basis points, after margin and minimum-price rules.';
comment on column public.orders.meal_plan_cost_total_kobo is
  'Meal Plan v2 snapshot (admin-only): sum of meal costs, or null when any cost was missing.';
comment on column public.orders.meal_plan_pricing_flags is
  'Meal Plan v2 snapshot (admin-only): pricing rules that changed the price, e.g. discount_capped_by_margin, cost_missing.';
comment on column public.orders.meal_plan_substitution_count is
  'Meal Plan v2 snapshot: number of scheduled meals swapped for the customer''s allergies.';

alter table public.order_items
  add column replaced_product_id uuid,
  add column replaced_variant_id uuid,
  add column replaced_product_name text,
  add column replaced_variant_name text,
  add column substitution_allergens text[] not null default '{}',
  add constraint order_items_replaced_product_fk
    foreign key (replaced_product_id) references public.products(id) on delete set null,
  add constraint order_items_replaced_variant_fk
    foreign key (replaced_variant_id) references public.product_variants(id) on delete set null,
  add constraint order_items_replaced_names_not_blank check (
    (replaced_product_name is null or btrim(replaced_product_name) <> '')
    and (replaced_variant_name is null or btrim(replaced_variant_name) <> '')
  ),
  -- Ids may later become null through ON DELETE SET NULL; the names are the
  -- permanent snapshot, so a substituted line is identified by its name.
  add constraint order_items_replaced_product_name_required
    check (replaced_product_id is null or replaced_product_name is not null),
  add constraint order_items_replaced_variant_name_required
    check (replaced_variant_id is null or replaced_variant_name is not null),
  add constraint order_items_replaced_variant_requires_product
    check (replaced_variant_name is null or replaced_product_name is not null),
  add constraint order_items_substitution_allergens_allowed check (private.is_unique_key_subset(
    substitution_allergens,
    array['peanut', 'tree_nut', 'dairy', 'egg', 'fish', 'shellfish', 'gluten', 'soy', 'sesame']
  )),
  -- One direction only: a meal with unconfirmed allergens can be swapped with
  -- no specific allergen to name (Cycle 8, reason "unconfirmed").
  add constraint order_items_substitution_allergens_on_swaps_only
    check (cardinality(substitution_allergens) = 0 or replaced_product_name is not null),
  add constraint order_items_substitution_scheduled
    check (replaced_product_name is null or scheduled_for is not null);

create index order_items_replaced_product_idx
  on public.order_items (replaced_product_id) where replaced_product_id is not null;
create index order_items_replaced_variant_idx
  on public.order_items (replaced_variant_id) where replaced_variant_id is not null;

comment on column public.order_items.replaced_product_name is
  'Meal Plan v2 snapshot: name of the originally scheduled meal this line replaced, or null when not swapped.';
comment on column public.order_items.substitution_allergens is
  'Meal Plan v2 snapshot: the customer''s allergens that forced this swap. Empty when not swapped.';

-- Order RLS (active admins only; service_role for the backend) already covers
-- these columns. No public view, guest grant or Realtime publication exposes
-- orders or order_items.

notify pgrst, 'reload schema';
