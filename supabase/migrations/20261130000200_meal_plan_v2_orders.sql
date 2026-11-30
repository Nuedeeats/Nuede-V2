-- Meal Plan v2, Cycle 9: server quote and order engine.
--
-- 1. create_order_atomic stores the Meal Plan v2 pricing snapshot on orders
--    and the swap fields on order items, and validates that the discount and
--    swap data are consistent before anything is written.
-- 2. A plan's own price is deprecated: meal_plans_visible_price_required is
--    dropped and the publish guard instead requires every scheduled meal to
--    be priced (the plan price is now the sum of its meals minus the
--    meal-plan discount, computed by the server).
--
-- Do not deploy on its own: release together with Meal Plan v2 cycles 10–12.

-- ---------------------------------------------------------------------------
-- 1. Order persistence. Based on the newest definition in
-- 20261103000100_create_fixed_meal_plans.sql; signature, grants and guards
-- unchanged so create_paystack_order_atomic keeps working. Every new field
-- defaults safely when absent, so cart callers and pre-v2 payloads behave
-- exactly as before.
-- ---------------------------------------------------------------------------
create or replace function public.create_order_atomic(p_order jsonb, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_order_id uuid := gen_random_uuid();
  created_reference text;
  created_at_value timestamptz;
  item jsonb;
  addon jsonb;
  created_item_id uuid;
  meals_total bigint;
  discount bigint;
  swap_count integer;
  swapped_lines integer;
  declared_allergies text[];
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

  if p_order ? 'meal_plan_pricing_flags'
    and jsonb_typeof(p_order -> 'meal_plan_pricing_flags') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Meal-plan pricing flags must be an array.';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) as line(value)
    where jsonb_typeof(line.value) is distinct from 'object'
      or (line.value ? 'substitution_allergens'
        and jsonb_typeof(line.value -> 'substitution_allergens') is distinct from 'array')
  ) then
    raise exception using errcode = '22023', message = 'Each order item must be an object and swap allergens must be an array.';
  end if;

  -- -------------------------------------------------------------------------
  -- Meal Plan v2 consistency. The table checks cover single-row rules; these
  -- cover the rules that span the order and its lines, with clear messages.
  -- -------------------------------------------------------------------------
  meals_total := (p_order ->> 'meal_plan_meals_total_kobo')::bigint;
  discount := (p_order ->> 'meal_plan_discount_kobo')::bigint;
  swap_count := (p_order ->> 'meal_plan_substitution_count')::integer;
  declared_allergies := array(select jsonb_array_elements_text(coalesce(p_order -> 'customer_allergies', '[]'::jsonb)));

  select count(*)::integer into swapped_lines
  from jsonb_array_elements(p_items) as line(value)
  where nullif(line.value ->> 'replaced_product_id', '') is not null
    or nullif(line.value ->> 'replaced_product_name', '') is not null;

  if meals_total is not null
    and (discount is null or discount <> meals_total - (p_order ->> 'subtotal_kobo')::bigint) then
    raise exception using
      errcode = '23514',
      constraint = 'orders_meal_plan_discount_integrity',
      message = 'The meal-plan discount must equal the meals total minus the subtotal.';
  end if;

  if swapped_lines > 0 and (p_order ->> 'order_type') is distinct from 'meal_plan' then
    raise exception using
      errcode = '23514',
      constraint = 'order_items_substitution_on_plans_only',
      message = 'Only meal-plan lines can record a meal swap.';
  end if;

  if (swapped_lines > 0 and swap_count is null)
    or (swap_count is not null and swap_count <> swapped_lines) then
    raise exception using
      errcode = '23514',
      constraint = 'orders_meal_plan_substitution_count_integrity',
      message = 'The meal-plan swap count must match the swapped lines.';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_items) as line(value)
    where (nullif(line.value ->> 'replaced_product_id', '') is not null
        or nullif(line.value ->> 'replaced_product_name', '') is not null)
      and (
        nullif(line.value ->> 'replaced_product_id', '') is null
        or (
          nullif(line.value ->> 'replaced_product_id', '')::uuid
            is not distinct from nullif(line.value ->> 'product_id', '')::uuid
          and nullif(line.value ->> 'replaced_variant_id', '')::uuid
            is not distinct from nullif(line.value ->> 'variant_id', '')::uuid
        )
      )
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'order_items_substitution_changes_meal',
      message = 'A swapped line must name the meal it replaced, and differ from it.';
  end if;

  -- A swap is only ever forced by an allergen the customer declared.
  if exists (
    select 1
    from jsonb_array_elements(p_items) as line(value),
      jsonb_array_elements_text(coalesce(line.value -> 'substitution_allergens', '[]'::jsonb)) as reason(key)
    where not (reason.key = any(declared_allergies))
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'order_items_substitution_allergens_declared',
      message = 'A swap can only name allergens the customer declared.';
  end if;

  created_reference := 'NUE-' || lpad(nextval('private.order_reference_sequence'::regclass)::text, 6, '0');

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
    customer_allergies_other, allergy_acknowledged,
    meal_plan_meals_total_kobo, meal_plan_discount_kobo,
    meal_plan_discount_bps_applied, meal_plan_cost_total_kobo,
    meal_plan_pricing_flags, meal_plan_substitution_count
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
    declared_allergies,
    nullif(p_order ->> 'customer_allergies_other', ''),
    coalesce((p_order ->> 'allergy_acknowledged')::boolean, false),
    meals_total,
    discount,
    (p_order ->> 'meal_plan_discount_bps_applied')::integer,
    (p_order ->> 'meal_plan_cost_total_kobo')::bigint,
    array(select jsonb_array_elements_text(coalesce(p_order -> 'meal_plan_pricing_flags', '[]'::jsonb))),
    swap_count
  ) returning created_at into created_at_value;

  for item in select value from jsonb_array_elements(p_items)
  loop
    insert into public.order_items (
      order_id, product_id, variant_id, product_name, variant_name,
      unit_base_price_kobo, quantity, line_total_kobo, calories, protein_g,
      carbohydrates_g, fat_g, scheduled_for, meal_slot,
      replaced_product_id, replaced_variant_id, replaced_product_name,
      replaced_variant_name, substitution_allergens
    ) values (
      created_order_id, nullif(item ->> 'product_id', '')::uuid,
      nullif(item ->> 'variant_id', '')::uuid, item ->> 'product_name',
      nullif(item ->> 'variant_name', ''),
      (item ->> 'unit_base_price_kobo')::bigint,
      (item ->> 'quantity')::integer, (item ->> 'line_total_kobo')::bigint,
      (item ->> 'calories')::numeric, (item ->> 'protein_g')::numeric,
      (item ->> 'carbohydrates_g')::numeric, (item ->> 'fat_g')::numeric,
      (item ->> 'scheduled_for')::date, nullif(item ->> 'meal_slot', ''),
      nullif(item ->> 'replaced_product_id', '')::uuid,
      nullif(item ->> 'replaced_variant_id', '')::uuid,
      nullif(item ->> 'replaced_product_name', ''),
      nullif(item ->> 'replaced_variant_name', ''),
      array(select jsonb_array_elements_text(coalesce(item -> 'substitution_allergens', '[]'::jsonb)))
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
  'Persists one already validated server-authoritative order, its meal-plan answers, Meal Plan v2 pricing snapshot and swap fields, and all child snapshots atomically; validates discount and swap consistency; callable only by the backend service role.';

-- ---------------------------------------------------------------------------
-- 2. The plan's own price is deprecated (decision D3). Customers pay the sum
-- of the (possibly swapped) meals minus the meal-plan discount.
-- ---------------------------------------------------------------------------
alter table public.meal_plans drop constraint meal_plans_visible_price_required;

comment on column public.meal_plans.price_kobo is
  'DEPRECATED (Meal Plan v2, Cycle 9): kept for history only and no longer used for pricing. The server prices a plan as the sum of its scheduled (possibly swapped) meals minus the meal-plan discount.';

-- Based on the newest definition in 20261103000100_create_fixed_meal_plans.sql.
-- The signature is unchanged so the publish guard and the schedule-save RPC
-- keep calling it; p_price_kobo is now ignored.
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

  -- Meal Plan v2: the plan is priced from its meals, so every scheduled meal
  -- needs a price: a standard meal's own price, or the scheduled option's.
  if exists (
    select 1
    from public.meal_plan_items as item
    join public.products as product on product.id = item.product_id
    left join public.product_variants as variant on variant.id = item.variant_id
    where item.meal_plan_id = p_plan_id
      and (
        (product.product_type = 'standard' and product.price_kobo is null)
        or (product.product_type = 'grouped' and (variant.id is null or variant.price_kobo is null))
      )
  ) then
    return 'Set a price for every meal in this plan before publishing.';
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

comment on function private.meal_plan_publish_problem(uuid, bigint, integer, text[]) is
  'Returns the first reason a plan cannot be shown to customers, or null. Meal Plan v2: requires a full schedule, a price on every scheduled meal or option, and confirmed allergens. p_price_kobo is ignored (deprecated).';

notify pgrst, 'reload schema';
