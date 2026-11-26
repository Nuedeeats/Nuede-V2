-- Fixed meal plans, Cycle 2 (client approval: 2 November 2026).
-- Adds meal allergens, five admin-managed fixed plans with schedules, an
-- atomic schedule-save RPC, a publish guard, customer goal/allergy answers on
-- orders, public read rules, Storage paths, Realtime and trusted auditing.
-- All five plans are created hidden, so customers see no change.
--
-- Keys must match packages/validation/src/mealPlans.js:
--   allergens: peanut, tree_nut, dairy, egg, fish, shellfish, gluten, soy, sesame
--   goals:     lose_weight, build_muscle, gain_weight, maintain_weight, eat_better
--   slots:     breakfast, lunch, dinner, snack

-- ---------------------------------------------------------------------------
-- Shared helper: a key array is a duplicate-free subset of an allowed list.
-- CHECK constraints cannot contain subqueries, so the rule lives in an
-- immutable function. It reads no table data.
-- ---------------------------------------------------------------------------
create or replace function private.is_unique_key_subset(p_values text[], p_allowed text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_values is not null
    and p_values <@ p_allowed
    and cardinality(p_values) = (select count(distinct value)::integer from unnest(p_values) as value);
$$;

alter function private.is_unique_key_subset(text[], text[]) owner to postgres;
-- Constraint expressions execute as the writing role, so every role that can
-- write a constrained table needs EXECUTE. The function exposes no data.
revoke all on function private.is_unique_key_subset(text[], text[]) from public;
grant execute on function private.is_unique_key_subset(text[], text[]) to anon, authenticated, service_role;

comment on function private.is_unique_key_subset(text[], text[]) is
  'Returns whether a key array contains only allowed keys, each at most once. Used by meal-plan, allergen and order CHECK constraints.';

-- ---------------------------------------------------------------------------
-- 1. Allergens on meals and options.
-- allergens_confirmed distinguishes "checked, contains none" from "not yet
-- reviewed"; the publish guard requires it for every meal in a plan.
-- ---------------------------------------------------------------------------
alter table public.products
  add column allergens text[] not null default '{}',
  add column allergens_confirmed boolean not null default false,
  add constraint products_allergens_allowed check (private.is_unique_key_subset(
    allergens,
    array['peanut', 'tree_nut', 'dairy', 'egg', 'fish', 'shellfish', 'gluten', 'soy', 'sesame']
  ));

alter table public.product_variants
  add column allergens text[] not null default '{}',
  add column allergens_confirmed boolean not null default false,
  add constraint product_variants_allergens_allowed check (private.is_unique_key_subset(
    allergens,
    array['peanut', 'tree_nut', 'dairy', 'egg', 'fish', 'shellfish', 'gluten', 'soy', 'sesame']
  ));

comment on column public.products.allergens is
  'Allergen keys contained in this meal. Plan allergens are always derived from these, never typed in.';
comment on column public.products.allergens_confirmed is
  'True once an admin has checked this meal''s allergens; an empty list is only trusted when confirmed.';
comment on column public.product_variants.allergens is
  'Allergen keys this option adds to its grouped meal.';
comment on column public.product_variants.allergens_confirmed is
  'True once an admin has checked this option''s allergens.';

-- The product and variant audit triggers list the fields they compare, so
-- they are redefined from their newest versions to include allergen changes.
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
    old.allergens, old.allergens_confirmed
  ) is distinct from row(
    new.category_id, new.product_type, new.name, new.slug, new.description,
    new.calories, new.protein_g, new.carbohydrates_g, new.fat_g,
    new.image_path, new.requires_variant_selection, new.default_variant_id,
    new.allergens, new.allergens_confirmed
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
  'Writes trusted product create, edit (including allergens), price, status, archive, restore, and permanent-deletion audit events for active admins.';

create or replace function private.audit_variant_change()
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
  select email into actor_email from public.admin_users
  where id = actor_id and is_active and role in ('owner', 'admin', 'editor');
  if actor_email is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, new_values
    ) values (
      actor_id, actor_email, 'variant_created', 'product_variant', new.id,
      to_jsonb(new) - 'created_at' - 'updated_at'
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values
    ) values (
      actor_id, actor_email, 'variant_removed', 'product_variant', old.id,
      to_jsonb(old) - 'created_at' - 'updated_at'
    );
    return old;
  end if;

  if old.price_kobo is distinct from new.price_kobo then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'variant_price_changed', 'product_variant', new.id,
      jsonb_build_object('price_kobo', old.price_kobo), jsonb_build_object('price_kobo', new.price_kobo)
    );
  end if;

  if old.status is distinct from new.status then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'variant_status_changed', 'product_variant', new.id,
      jsonb_build_object('status', old.status), jsonb_build_object('status', new.status)
    );
  end if;

  if old.sort_order is distinct from new.sort_order then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'variant_reordered', 'product_variant', new.id,
      jsonb_build_object('sort_order', old.sort_order), jsonb_build_object('sort_order', new.sort_order)
    );
  end if;

  if row(
    old.name, old.description, old.calories, old.protein_g,
    old.carbohydrates_g, old.fat_g, old.image_path,
    old.allergens, old.allergens_confirmed
  ) is distinct from row(
    new.name, new.description, new.calories, new.protein_g,
    new.carbohydrates_g, new.fat_g, new.image_path,
    new.allergens, new.allergens_confirmed
  ) then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'variant_updated', 'product_variant', new.id,
      to_jsonb(old) - 'created_at' - 'updated_at' - 'price_kobo' - 'status' - 'sort_order',
      to_jsonb(new) - 'created_at' - 'updated_at' - 'price_kobo' - 'status' - 'sort_order'
    );
  end if;

  return new;
end;
$$;

alter function private.audit_variant_change() owner to postgres;
revoke all on function private.audit_variant_change() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Meal plans.
-- ---------------------------------------------------------------------------
create table public.meal_plans (
  id uuid primary key default gen_random_uuid(),
  slug text not null,
  name text not null,
  tagline text not null default '',
  description text not null default '',
  image_path text,
  price_kobo bigint,
  duration_days integer not null default 5,
  included_slots text[] not null default '{breakfast,lunch,dinner}',
  goal_keys text[] not null default '{}',
  status text not null default 'hidden',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint meal_plans_slug_unique unique (slug),
  constraint meal_plans_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint meal_plans_slug_length check (char_length(slug) between 1 and 120),
  constraint meal_plans_name_not_blank check (btrim(name) <> ''),
  constraint meal_plans_name_length check (char_length(name) <= 120),
  constraint meal_plans_tagline_length check (char_length(tagline) <= 120),
  constraint meal_plans_description_length check (char_length(description) <= 1000),
  constraint meal_plans_image_path_not_blank check (image_path is null or btrim(image_path) <> ''),
  constraint meal_plans_price_nonnegative check (price_kobo is null or price_kobo >= 0),
  constraint meal_plans_duration_range check (duration_days between 1 and 14),
  constraint meal_plans_included_slots_allowed check (
    cardinality(included_slots) > 0
    and private.is_unique_key_subset(included_slots, array['breakfast', 'lunch', 'dinner', 'snack'])
  ),
  constraint meal_plans_goal_keys_allowed check (private.is_unique_key_subset(
    goal_keys,
    array['lose_weight', 'build_muscle', 'gain_weight', 'maintain_weight', 'eat_better']
  )),
  constraint meal_plans_status_allowed check (status in ('available', 'sold_out', 'hidden')),
  constraint meal_plans_sort_order_nonnegative check (sort_order >= 0),
  constraint meal_plans_visible_price_required check (status = 'hidden' or price_kobo is not null)
);

create index meal_plans_public_sort_idx on public.meal_plans (sort_order, id) where status <> 'hidden';

create trigger meal_plans_set_updated_at
before update on public.meal_plans
for each row execute function public.set_updated_at();

comment on table public.meal_plans is
  'Admin-managed fixed meal plans (approved 2 November 2026). One fixed price per plan; customers choose only the start date.';
comment on column public.meal_plans.image_path is
  'Object path in the public product-images bucket under meal-plans/<plan id>/; never a project URL.';

-- ---------------------------------------------------------------------------
-- 3. Plan schedule: exactly one meal per day and slot.
-- ---------------------------------------------------------------------------
create table public.meal_plan_items (
  id uuid primary key default gen_random_uuid(),
  meal_plan_id uuid not null,
  day_number integer not null,
  meal_slot text not null,
  product_id uuid not null,
  variant_id uuid,
  created_at timestamptz not null default now(),
  constraint meal_plan_items_meal_plan_fk
    foreign key (meal_plan_id) references public.meal_plans(id) on delete cascade,
  constraint meal_plan_items_product_fk
    foreign key (product_id) references public.products(id) on delete restrict,
  constraint meal_plan_items_variant_fk
    foreign key (variant_id) references public.product_variants(id) on delete restrict,
  constraint meal_plan_items_day_positive check (day_number >= 1),
  constraint meal_plan_items_meal_slot_allowed
    check (meal_slot in ('breakfast', 'lunch', 'dinner', 'snack')),
  constraint meal_plan_items_day_slot_unique unique (meal_plan_id, day_number, meal_slot)
);

create index meal_plan_items_product_idx on public.meal_plan_items (product_id);
create index meal_plan_items_variant_idx on public.meal_plan_items (variant_id) where variant_id is not null;

comment on table public.meal_plan_items is
  'Fixed meal for one day and slot of a plan. No add-ons; quantity is always one serving.';

-- save_meal_plan_schedule marks its own transaction with this plan ID so the
-- guards below defer to the whole-schedule check it runs before returning.
-- PostgREST clients cannot set arbitrary settings; bypassing it would at most
-- let an admin leave their own published plan incomplete, which the order
-- engine rejects independently.
create or replace function private.is_saving_meal_plan_schedule(p_plan_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('nuede.meal_plan_schedule_save', true), '') = p_plan_id::text;
$$;

alter function private.is_saving_meal_plan_schedule(uuid) owner to postgres;
revoke all on function private.is_saving_meal_plan_schedule(uuid) from public, anon, authenticated;

create or replace function private.validate_meal_plan_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  plan_duration integer;
  plan_slots text[];
  plan_status text;
  meal_type text;
begin
  if tg_op = 'DELETE' then
    select status into plan_status from public.meal_plans where id = old.meal_plan_id;
    -- A missing parent means the whole plan is being deleted (cascade).
    if plan_status is not null and plan_status <> 'hidden'
      and not private.is_saving_meal_plan_schedule(old.meal_plan_id) then
      raise exception using
        errcode = '23514',
        constraint = 'meal_plan_items_published_plan_locked',
        message = 'This plan is visible to customers. Change its meals with the schedule editor, or hide it first.';
    end if;
    return old;
  end if;

  select duration_days, included_slots, status
    into plan_duration, plan_slots, plan_status
  from public.meal_plans
  where id = new.meal_plan_id;

  -- A missing plan is reported by the foreign key.
  if plan_duration is null then return new; end if;

  if plan_status <> 'hidden' and not private.is_saving_meal_plan_schedule(new.meal_plan_id) then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_published_plan_locked',
      message = 'This plan is visible to customers. Change its meals with the schedule editor, or hide it first.';
  end if;

  if tg_op = 'UPDATE' and old.meal_plan_id is distinct from new.meal_plan_id then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_plan_is_stable',
      message = 'A scheduled meal cannot be moved to another plan.';
  end if;

  if new.day_number > plan_duration then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_day_within_duration',
      message = format('Day %s is outside this %s-day plan.', new.day_number, plan_duration);
  end if;

  if not (new.meal_slot = any(plan_slots)) then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_slot_included',
      message = format('This plan does not include %s.', new.meal_slot);
  end if;

  select product_type into meal_type from public.products where id = new.product_id;

  if new.variant_id is not null and not exists (
    select 1 from public.product_variants as variant
    where variant.id = new.variant_id and variant.product_id = new.product_id
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_variant_belongs_to_product',
      message = 'The chosen option does not belong to this meal.';
  end if;

  if meal_type = 'grouped' and new.variant_id is null then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_grouped_variant_required',
      message = 'Choose an option for this meal.';
  end if;

  if meal_type = 'standard' and new.variant_id is not null then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_standard_variant_forbidden',
      message = 'This meal has no options to choose from.';
  end if;

  return new;
end;
$$;

alter function private.validate_meal_plan_item() owner to postgres;
revoke all on function private.validate_meal_plan_item() from public, anon, authenticated;

create trigger meal_plan_items_validate
before insert or update or delete on public.meal_plan_items
for each row execute function private.validate_meal_plan_item();

-- ---------------------------------------------------------------------------
-- 4. Publish guard.
-- ---------------------------------------------------------------------------
-- Returns the first reason a plan with the given shape cannot be shown to
-- customers, or null when it can. Mirrored in the Cycle 4 admin readiness check.
create or replace function private.meal_plan_publish_problem(
  p_plan_id uuid,
  p_price_kobo bigint,
  p_duration_days integer,
  p_included_slots text[]
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  filled integer;
  expected integer := p_duration_days * cardinality(p_included_slots);
begin
  if p_price_kobo is null then
    return 'Set a price before publishing this plan.';
  end if;

  -- Items are unique per day/slot and must fit the plan's shape, so the
  -- schedule is complete exactly when the in-shape count is days × slots.
  select count(*)::integer into filled
  from public.meal_plan_items as item
  where item.meal_plan_id = p_plan_id
    and item.day_number between 1 and p_duration_days
    and item.meal_slot = any(p_included_slots);

  if filled <> expected then
    return format('Fill every meal before publishing: %s of %s filled.', filled, expected);
  end if;

  if exists (
    select 1
    from public.meal_plan_items as item
    join public.products as product on product.id = item.product_id
    left join public.product_variants as variant on variant.id = item.variant_id
    where item.meal_plan_id = p_plan_id
      and (not product.allergens_confirmed or (variant.id is not null and not variant.allergens_confirmed))
  ) then
    return 'Confirm the allergen information for every meal in this plan before publishing.';
  end if;

  return null;
end;
$$;

alter function private.meal_plan_publish_problem(uuid, bigint, integer, text[]) owner to postgres;
revoke all on function private.meal_plan_publish_problem(uuid, bigint, integer, text[]) from public, anon, authenticated;

create or replace function private.guard_meal_plan_publication()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  problem text;
begin
  -- Shrinking the length or removing a slot must not strand scheduled meals.
  -- The schedule-save RPC deletes items before it reshapes the plan.
  if tg_op = 'UPDATE'
    and row(old.duration_days, old.included_slots) is distinct from row(new.duration_days, new.included_slots)
    and exists (
      select 1 from public.meal_plan_items as item
      where item.meal_plan_id = new.id
        and (item.day_number > new.duration_days or not (item.meal_slot = any(new.included_slots)))
    )
  then
    raise exception using
      errcode = '23514',
      constraint = 'meal_plan_items_within_plan_shape',
      message = 'Remove the meals outside the new length or slots first, or save the whole schedule at once.';
  end if;

  if new.status = 'hidden' or private.is_saving_meal_plan_schedule(new.id) then
    return new;
  end if;

  if tg_op = 'INSERT'
    or old.status is distinct from new.status
    or old.price_kobo is distinct from new.price_kobo
    or old.duration_days is distinct from new.duration_days
    or old.included_slots is distinct from new.included_slots
  then
    problem := private.meal_plan_publish_problem(new.id, new.price_kobo, new.duration_days, new.included_slots);
    if problem is not null then
      raise exception using
        errcode = '23514',
        constraint = 'meal_plan_publish_requirements',
        message = problem;
    end if;
  end if;

  return new;
end;
$$;

alter function private.guard_meal_plan_publication() owner to postgres;
revoke all on function private.guard_meal_plan_publication() from public, anon, authenticated;

create trigger meal_plans_guard_publication
before insert or update on public.meal_plans
for each row execute function private.guard_meal_plan_publication();

-- ---------------------------------------------------------------------------
-- 5. Atomic schedule save.
-- ---------------------------------------------------------------------------
create or replace function public.save_meal_plan_schedule(
  p_plan_id uuid,
  p_duration_days integer,
  p_included_slots text[],
  p_items jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
  plan_record public.meal_plans%rowtype;
  previous_items jsonb;
  new_items jsonb;
  problem text;
begin
  if not (select private.is_active_admin()) then
    raise exception using errcode = '42501', message = 'Active administrator access is required.';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Meal-plan items must be an array.';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) as element(value)
    where jsonb_typeof(element.value) is distinct from 'object'
  ) then
    raise exception using errcode = '22023', message = 'Each meal-plan item must be an object.';
  end if;

  select * into plan_record from public.meal_plans where id = p_plan_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Meal plan not found.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day_number', day_number, 'meal_slot', meal_slot,
    'product_id', product_id, 'variant_id', variant_id
  ) order by day_number, meal_slot), '[]'::jsonb)
    into previous_items
  from public.meal_plan_items where meal_plan_id = p_plan_id;

  -- Mark this transaction so the item and publish guards defer to the single
  -- whole-schedule check below. Any failure rolls back every step.
  perform set_config('nuede.meal_plan_schedule_save', p_plan_id::text, true);

  delete from public.meal_plan_items where meal_plan_id = p_plan_id;

  update public.meal_plans
  set duration_days = p_duration_days, included_slots = p_included_slots
  where id = p_plan_id;

  insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id)
  select p_plan_id, item.day_number, item.meal_slot, item.product_id, item.variant_id
  from jsonb_to_recordset(p_items) as item(day_number integer, meal_slot text, product_id uuid, variant_id uuid);

  if plan_record.status <> 'hidden' then
    problem := private.meal_plan_publish_problem(p_plan_id, plan_record.price_kobo, p_duration_days, p_included_slots);
    if problem is not null then
      raise exception using
        errcode = '23514',
        constraint = 'meal_plan_publish_requirements',
        message = problem;
    end if;
  end if;

  perform set_config('nuede.meal_plan_schedule_save', '', true);

  select coalesce(jsonb_agg(jsonb_build_object(
    'day_number', day_number, 'meal_slot', meal_slot,
    'product_id', product_id, 'variant_id', variant_id
  ) order by day_number, meal_slot), '[]'::jsonb)
    into new_items
  from public.meal_plan_items where meal_plan_id = p_plan_id;

  select email into actor_email from public.admin_users
  where id = actor_id and is_active and role in ('owner', 'admin', 'editor');

  -- One audit row per save; per-item rows would bury the change in noise.
  insert into public.admin_audit_log (
    admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
  ) values (
    actor_id, actor_email, 'meal_plan_schedule_replaced', 'meal_plan', p_plan_id,
    jsonb_build_object('duration_days', plan_record.duration_days, 'included_slots', to_jsonb(plan_record.included_slots), 'items', previous_items),
    jsonb_build_object('duration_days', p_duration_days, 'included_slots', to_jsonb(p_included_slots), 'items', new_items)
  );
end;
$$;

alter function public.save_meal_plan_schedule(uuid, integer, text[], jsonb) owner to postgres;
revoke all on function public.save_meal_plan_schedule(uuid, integer, text[], jsonb) from public, anon, authenticated;
grant execute on function public.save_meal_plan_schedule(uuid, integer, text[], jsonb) to authenticated;

comment on function public.save_meal_plan_schedule(uuid, integer, text[], jsonb) is
  'Active-admin RPC: atomically sets a plan''s length and slots and replaces every scheduled meal. p_items is an array of {day_number, meal_slot, product_id, variant_id}. Fails as a whole.';

-- ---------------------------------------------------------------------------
-- 6. Customer answers on orders.
-- ---------------------------------------------------------------------------
alter table public.orders
  add column meal_plan_id uuid,
  add column meal_plan_name text,
  add column customer_goal text,
  add column customer_allergies text[] not null default '{}',
  add column customer_allergies_other text,
  add column allergy_acknowledged boolean not null default false,
  add constraint orders_meal_plan_fk
    foreign key (meal_plan_id) references public.meal_plans(id) on delete set null,
  add constraint orders_meal_plan_name_not_blank
    check (meal_plan_name is null or btrim(meal_plan_name) <> ''),
  add constraint orders_customer_goal_allowed check (
    customer_goal is null
    or customer_goal in ('lose_weight', 'build_muscle', 'gain_weight', 'maintain_weight', 'eat_better')
  ),
  add constraint orders_customer_allergies_allowed check (private.is_unique_key_subset(
    customer_allergies,
    array['peanut', 'tree_nut', 'dairy', 'egg', 'fish', 'shellfish', 'gluten', 'soy', 'sesame']
  )),
  add constraint orders_customer_allergies_other_valid check (
    customer_allergies_other is null
    or (
      char_length(customer_allergies_other) <= 300
      and btrim(customer_allergies_other) <> ''
      and customer_allergies_other = btrim(customer_allergies_other)
    )
  );

-- NOT VALID (as in Cycle 17) leaves historical test orders alone while every
-- new or changed meal-plan order must name its plan for the kitchen.
alter table public.orders
  add constraint orders_meal_plan_name_required
  check (order_type <> 'meal_plan' or meal_plan_name is not null) not valid;

-- Plans may now last 1–14 days. The Cycle 2 check allowed only 2–7. Widening
-- keeps every existing row valid, so the replacement is validated normally.
alter table public.orders drop constraint orders_meal_plan_dates_integrity;
alter table public.orders add constraint orders_meal_plan_dates_integrity check (
  (
    order_type = 'cart'
    and meal_plan_start_date is null
    and meal_plan_end_date is null
  )
  or
  (
    order_type = 'meal_plan'
    and meal_plan_start_date is not null
    and meal_plan_end_date is not null
    and meal_plan_end_date - meal_plan_start_date between 0 and 13
  )
);

create index orders_meal_plan_idx on public.orders (meal_plan_id) where meal_plan_id is not null;

comment on column public.orders.customer_allergies is
  'Allergen keys the customer declared; shown prominently to the kitchen and in WhatsApp.';
comment on column public.orders.customer_allergies_other is
  'Trimmed free-text "Other allergies" answer (at most 300 characters), or null.';

-- ---------------------------------------------------------------------------
-- 7. Order persistence. Based on the newest definition in
-- 20260906000300_import_menu_macros.sql; signature and guards unchanged so
-- create_paystack_order_atomic keeps working. New fields default safely when
-- absent, so existing cart callers are unaffected.
-- ---------------------------------------------------------------------------
create or replace function public.create_order_atomic(p_order jsonb, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_order_id uuid := gen_random_uuid();
  created_reference text := 'NUE-' || lpad(nextval('private.order_reference_sequence'::regclass)::text, 6, '0');
  created_at_value timestamptz;
  item jsonb;
  addon jsonb;
  created_item_id uuid;
begin
  -- Initial payment and fulfilment states are hard-coded here rather than trusted
  -- from JSON so even a compromised caller cannot create a paid/delivered order.
  if jsonb_typeof(p_order) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Order payload must be an object.';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Order items must be a non-empty array.';
  end if;

  if jsonb_array_length(p_items) = 0 then
    raise exception using errcode = '22023', message = 'Order items must be a non-empty array.';
  end if;

  if p_order ? 'customer_allergies'
    and jsonb_typeof(p_order -> 'customer_allergies') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Customer allergies must be an array.';
  end if;

  -- Catalog names, prices, nutrition, and delivery data are purchase-time
  -- snapshots; later catalog edits must not rewrite order history.
  insert into public.orders (
    id, order_reference, order_type, customer_name, customer_phone,
    customer_email, delivery_address, delivery_landmark, delivery_zone_id,
    delivery_zone_name, payment_method, payment_status, fulfilment_status,
    subtotal_kobo, delivery_fee_kobo, total_kobo, total_calories,
    total_protein_g, total_carbohydrates_g, total_fat_g,
    nutrition_completeness, meal_plan_start_date, meal_plan_end_date,
    meal_plan_id, meal_plan_name, customer_goal, customer_allergies,
    customer_allergies_other, allergy_acknowledged
  ) values (
    created_order_id, created_reference, p_order ->> 'order_type',
    p_order ->> 'customer_name', p_order ->> 'customer_phone',
    nullif(p_order ->> 'customer_email', ''), p_order ->> 'delivery_address',
    nullif(p_order ->> 'delivery_landmark', ''),
    nullif(p_order ->> 'delivery_zone_id', '')::uuid,
    p_order ->> 'delivery_zone_name', p_order ->> 'payment_method',
    'unpaid', 'pending', (p_order ->> 'subtotal_kobo')::bigint,
    (p_order ->> 'delivery_fee_kobo')::bigint,
    (p_order ->> 'total_kobo')::bigint,
    (p_order ->> 'total_calories')::numeric,
    (p_order ->> 'total_protein_g')::numeric,
    (p_order ->> 'total_carbohydrates_g')::numeric,
    (p_order ->> 'total_fat_g')::numeric,
    p_order ->> 'nutrition_completeness',
    (p_order ->> 'meal_plan_start_date')::date,
    (p_order ->> 'meal_plan_end_date')::date,
    nullif(p_order ->> 'meal_plan_id', '')::uuid,
    nullif(p_order ->> 'meal_plan_name', ''),
    nullif(p_order ->> 'customer_goal', ''),
    array(select jsonb_array_elements_text(coalesce(p_order -> 'customer_allergies', '[]'::jsonb))),
    nullif(p_order ->> 'customer_allergies_other', ''),
    coalesce((p_order ->> 'allergy_acknowledged')::boolean, false)
  ) returning created_at into created_at_value;

  for item in select value from jsonb_array_elements(p_items)
  loop
    insert into public.order_items (
      order_id, product_id, variant_id, product_name, variant_name,
      unit_base_price_kobo, quantity, line_total_kobo, calories, protein_g,
      carbohydrates_g, fat_g, scheduled_for, meal_slot
    ) values (
      created_order_id, nullif(item ->> 'product_id', '')::uuid,
      nullif(item ->> 'variant_id', '')::uuid, item ->> 'product_name',
      nullif(item ->> 'variant_name', ''),
      (item ->> 'unit_base_price_kobo')::bigint,
      (item ->> 'quantity')::integer, (item ->> 'line_total_kobo')::bigint,
      (item ->> 'calories')::numeric, (item ->> 'protein_g')::numeric,
      (item ->> 'carbohydrates_g')::numeric, (item ->> 'fat_g')::numeric,
      (item ->> 'scheduled_for')::date, nullif(item ->> 'meal_slot', '')
    ) returning id into created_item_id;

    if item ? 'addons' and jsonb_typeof(item -> 'addons') is distinct from 'array' then
      raise exception using errcode = '22023', message = 'Order item add-ons must be an array.';
    end if;

    for addon in select value from jsonb_array_elements(coalesce(item -> 'addons', '[]'::jsonb))
    loop
      insert into public.order_item_addons (
        order_item_id, addon_id, addon_name, unit_price_kobo, calories,
        protein_g, carbohydrates_g, fat_g
      ) values (
        created_item_id, nullif(addon ->> 'addon_id', '')::uuid,
        addon ->> 'addon_name', (addon ->> 'unit_price_kobo')::bigint,
        (addon ->> 'calories')::numeric, (addon ->> 'protein_g')::numeric,
        (addon ->> 'carbohydrates_g')::numeric, (addon ->> 'fat_g')::numeric
      );
    end loop;
  end loop;

  return jsonb_build_object(
    'order_id', created_order_id,
    'order_reference', created_reference,
    'created_at', created_at_value,
    'payment_status', 'unpaid',
    'fulfilment_status', 'pending'
  );
end;
$$;

alter function public.create_order_atomic(jsonb, jsonb) owner to postgres;
revoke all on function public.create_order_atomic(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_order_atomic(jsonb, jsonb) to service_role;

comment on function public.create_order_atomic(jsonb, jsonb) is
  'Persists one already validated server-authoritative order, its meal-plan and allergy answers, and all child snapshots atomically; callable only by the backend service role.';

-- ---------------------------------------------------------------------------
-- 8. Access rules. Guests read only customer-facing columns of visible plans;
-- active admins manage everything; the backend has full access.
-- ---------------------------------------------------------------------------
alter table public.meal_plans enable row level security;
alter table public.meal_plan_items enable row level security;

revoke all privileges on table public.meal_plans, public.meal_plan_items from public, anon, authenticated;
grant all privileges on table public.meal_plans, public.meal_plan_items to service_role;

-- Column-scoped guest grants, following 20260904000400_use_invoker_public_views.sql.
grant select (
  id, slug, name, tagline, description, image_path, price_kobo,
  duration_days, included_slots, goal_keys, status, sort_order
) on public.meal_plans to anon;
grant select (id, meal_plan_id, day_number, meal_slot, product_id, variant_id)
  on public.meal_plan_items to anon;

-- Authenticated keeps table-wide privileges for admin work; RLS limits a
-- non-admin JWT to the same visible rows guests see (as for products).
grant select, insert, update, delete on table public.meal_plans, public.meal_plan_items to authenticated;

create policy meal_plans_public_select
on public.meal_plans
for select
to anon, authenticated
using (status in ('available', 'sold_out'));

create policy meal_plan_items_public_select
on public.meal_plan_items
for select
to anon, authenticated
using (
  exists (
    select 1
    from public.meal_plans as plan
    where plan.id = meal_plan_items.meal_plan_id
      and plan.status in ('available', 'sold_out')
  )
);

create policy meal_plans_active_admin_select on public.meal_plans
for select to authenticated using ((select private.is_active_admin()));
create policy meal_plans_active_admin_insert on public.meal_plans
for insert to authenticated with check ((select private.is_active_admin()));
create policy meal_plans_active_admin_update on public.meal_plans
for update to authenticated
using ((select private.is_active_admin()))
with check ((select private.is_active_admin()));
create policy meal_plans_active_admin_delete on public.meal_plans
for delete to authenticated using ((select private.is_active_admin()));

create policy meal_plan_items_active_admin_select on public.meal_plan_items
for select to authenticated using ((select private.is_active_admin()));
create policy meal_plan_items_active_admin_insert on public.meal_plan_items
for insert to authenticated with check ((select private.is_active_admin()));
create policy meal_plan_items_active_admin_update on public.meal_plan_items
for update to authenticated
using ((select private.is_active_admin()))
with check ((select private.is_active_admin()));
create policy meal_plan_items_active_admin_delete on public.meal_plan_items
for delete to authenticated using ((select private.is_active_admin()));

-- ---------------------------------------------------------------------------
-- 9. Storage: plan images live beside meal images under meal-plans/<uuid>/.
-- ---------------------------------------------------------------------------
drop policy product_images_active_admin_insert on storage.objects;
drop policy product_images_active_admin_update on storage.objects;

create policy product_images_active_admin_insert
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'product-images'
  and (select private.is_active_admin())
  and name ~ '^(products|variants|meal-plans)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f-]+\.(jpg|jpeg|png|webp|avif)$'
);

create policy product_images_active_admin_update
on storage.objects
for update
to authenticated
using (
  bucket_id = 'product-images'
  and (select private.is_active_admin())
)
with check (
  bucket_id = 'product-images'
  and (select private.is_active_admin())
  and name ~ '^(products|variants|meal-plans)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f-]+\.(jpg|jpeg|png|webp|avif)$'
);

-- ---------------------------------------------------------------------------
-- 10. Realtime and trusted audit.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meal_plans'
    ) then
      alter publication supabase_realtime add table public.meal_plans;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meal_plan_items'
    ) then
      alter publication supabase_realtime add table public.meal_plan_items;
    end if;
  end if;
end;
$$;

create or replace function private.audit_meal_plan_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
  saving_schedule boolean;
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
      actor_id, actor_email, 'meal_plan_created', 'meal_plan', new.id,
      to_jsonb(new) - 'created_at' - 'updated_at'
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values
    ) values (
      actor_id, actor_email, 'meal_plan_removed', 'meal_plan', old.id,
      to_jsonb(old) - 'created_at' - 'updated_at'
    );
    return old;
  end if;

  if old.price_kobo is distinct from new.price_kobo then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'meal_plan_price_changed', 'meal_plan', new.id,
      jsonb_build_object('price_kobo', old.price_kobo),
      jsonb_build_object('price_kobo', new.price_kobo)
    );
  end if;

  if old.status is distinct from new.status then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'meal_plan_status_changed', 'meal_plan', new.id,
      jsonb_build_object('status', old.status),
      jsonb_build_object('status', new.status)
    );
  end if;

  -- Length and slot changes made by save_meal_plan_schedule are recorded once
  -- in its meal_plan_schedule_replaced event instead.
  saving_schedule := private.is_saving_meal_plan_schedule(new.id);

  if row(
    old.slug, old.name, old.tagline, old.description, old.image_path,
    old.goal_keys, old.sort_order,
    case when saving_schedule then null else old.duration_days end,
    case when saving_schedule then null else old.included_slots end
  ) is distinct from row(
    new.slug, new.name, new.tagline, new.description, new.image_path,
    new.goal_keys, new.sort_order,
    case when saving_schedule then null else new.duration_days end,
    case when saving_schedule then null else new.included_slots end
  ) then
    insert into public.admin_audit_log (
      admin_user_id, admin_email_snapshot, action, entity_type, entity_id, previous_values, new_values
    ) values (
      actor_id, actor_email, 'meal_plan_updated', 'meal_plan', new.id,
      to_jsonb(old) - 'created_at' - 'updated_at' - 'price_kobo' - 'status',
      to_jsonb(new) - 'created_at' - 'updated_at' - 'price_kobo' - 'status'
    );
  end if;

  return new;
end;
$$;

alter function private.audit_meal_plan_change() owner to postgres;
revoke all on function private.audit_meal_plan_change() from public, anon, authenticated;

create trigger meal_plans_write_audit
after insert or update or delete on public.meal_plans
for each row execute function private.audit_meal_plan_change();

comment on function private.audit_meal_plan_change() is
  'Writes trusted meal_plan_created, _updated, _status_changed, _price_changed and _removed events for active admins. Schedule saves write meal_plan_schedule_replaced.';

-- ---------------------------------------------------------------------------
-- 11. The five fixed plans, hidden and unpriced until the admin prepares them.
-- Default shape is assumption A1: 5 days, breakfast + lunch + dinner.
-- ---------------------------------------------------------------------------
insert into public.meal_plans (
  slug, name, description, goal_keys, status, price_kobo, duration_days, included_slots, sort_order
) values
  (
    'nuede-lean', 'Nuede Lean',
    'Designed for people who want to lose weight or get leaner through balanced, portion-conscious meals that support their goals without compromising nutrition.',
    '{lose_weight}', 'hidden', null, 5, '{breakfast,lunch,dinner}', 10
  ),
  (
    'nuede-build', 'Nuede Build',
    'Designed for people who want to build muscle and support recovery through balanced meals with adequate protein and energy.',
    '{build_muscle}', 'hidden', null, 5, '{breakfast,lunch,dinner}', 20
  ),
  (
    'nuede-gain', 'Nuede Gain',
    'Designed for people who want to gain weight through nourishing, energy-rich meals that help them increase their calorie intake.',
    '{gain_weight}', 'hidden', null, 5, '{breakfast,lunch,dinner}', 30
  ),
  (
    'nuede-balance', 'Nuede Balance',
    'Designed for people who want to maintain their current weight while enjoying balanced, satisfying meals.',
    '{maintain_weight}', 'hidden', null, 5, '{breakfast,lunch,dinner}', 40
  ),
  (
    'nuede-nourish', 'Nuede Nourish',
    'Designed for people who want to eat better, improve their everyday food choices, and maintain a healthier lifestyle without necessarily focusing on weight loss or weight gain.',
    '{eat_better}', 'hidden', null, 5, '{breakfast,lunch,dinner}', 50
  )
on conflict (slug) do nothing;

notify pgrst, 'reload schema';
