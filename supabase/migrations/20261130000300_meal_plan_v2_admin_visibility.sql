-- Meal Plan v2, Cycle 11: admin visibility.
--
-- Admin-only reporting changes. No public table, view, policy or grant
-- changes; nothing here is readable by anon, and no cost or margin data is
-- added to any result.
--
-- 1. private.meal_plan_sales (only definition: 20261103000200) keeps its five
--    columns and gains, per Lagos sale date and plan:
--      meals_total_kobo   sum of the Meal Plan v2 meals-total snapshot
--                         (orders placed before v2 have none and add 0);
--      discount_kobo      total meal-plan discount given;
--      orders_with_swaps  paid orders with at least one allergy swap.
--    CREATE OR REPLACE VIEW may only append columns, so the existing columns
--    keep their names, types and order. It stays a private view with no
--    browser-role privileges, read only through the security-definer RPC.
-- 2. public.get_admin_sales_analytics (newest: 20261103000200) is unchanged
--    except that each meal_plan_sales entry gains meals_total_kobo,
--    discount_kobo (kobo as text, like revenue_kobo) and orders_with_swaps.
--    Active-admin check, Africa/Lagos dates, every other payload field and
--    the grants are unchanged.
-- 3. public.list_admin_orders (newest: 20261103000300) gains the
--    meal_plan_substitution_count column so the Orders list can show an
--    "Allergy swaps" badge. Adding a result column changes the return type,
--    which CREATE OR REPLACE cannot do, so the function is dropped and
--    recreated in this transaction with the same arguments, active-admin
--    check, filters, search, ordering, page-size cap and grants.
--
-- Do not deploy on its own: release together with Meal Plan v2 cycles 9–12.

-- ---------------------------------------------------------------------------
-- 1. Meal-plan sales aggregate.
-- ---------------------------------------------------------------------------
create or replace view private.meal_plan_sales as
select
  sale.sale_date,
  order_row.meal_plan_id,
  coalesce(order_row.meal_plan_name, 'Unnamed meal plan') as meal_plan_name,
  count(*)::bigint as paid_orders,
  sum(sale.revenue_kobo)::bigint as revenue_kobo,
  coalesce(sum(order_row.meal_plan_meals_total_kobo), 0)::bigint as meals_total_kobo,
  coalesce(sum(order_row.meal_plan_discount_kobo), 0)::bigint as discount_kobo,
  count(*) filter (where coalesce(order_row.meal_plan_substitution_count, 0) > 0)::bigint as orders_with_swaps
from private.analytics_eligible_sales as sale
join public.orders as order_row on order_row.id = sale.order_id
where sale.order_type = 'meal_plan'
group by sale.sale_date, order_row.meal_plan_id, coalesce(order_row.meal_plan_name, 'Unnamed meal plan');

comment on view private.meal_plan_sales is
  'Verified meal-plan revenue per plan and Africa/Lagos sale date; revenue is the order total, as in order_type_sales. Meal Plan v2 adds the meals-total value, the discount given (orders before v2 add 0) and the number of orders with allergy swaps.';

revoke all on private.meal_plan_sales from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Sales analytics RPC.
-- ---------------------------------------------------------------------------
create or replace function public.get_admin_sales_analytics(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not (select private.is_active_admin()) then
    raise exception using errcode = '42501', message = 'ADMIN_ACCESS_REQUIRED';
  end if;

  if p_from is null or p_to is null or p_from > p_to then
    raise exception using errcode = '22023', message = 'INVALID_ANALYTICS_DATE_RANGE';
  end if;

  with
  range_sales as (
    select *
    from private.analytics_eligible_sales
    where sale_date between p_from and p_to
  ),
  summary as (
    select
      coalesce(sum(sale.revenue_kobo), 0)::bigint as revenue_kobo,
      count(*)::bigint as paid_orders,
      coalesce((
        select sum(item.quantity)::bigint
        from range_sales as item_sale
        join public.order_items as item on item.order_id = item_sale.order_id
      ), 0)::bigint as items_sold
    from range_sales as sale
  ),
  daily as (
    select
      (p_from + series.day_offset)::date as sale_date,
      coalesce(metric.revenue_kobo, 0)::bigint as revenue_kobo,
      coalesce(metric.paid_orders, 0)::bigint as paid_orders,
      coalesce(metric.items_sold, 0)::bigint as items_sold
    from generate_series(0, p_to - p_from) as series(day_offset)
    left join private.daily_sales as metric on metric.sale_date = p_from + series.day_offset
  ),
  products as (
    select
      product.product_id,
      product.product_name,
      sum(product.quantity_sold)::bigint as quantity_sold,
      sum(product.revenue_kobo)::bigint as revenue_kobo
    from private.product_sales as product
    where product.sale_date between p_from and p_to
    group by product.product_id, product.product_name
  ),
  variants as (
    select
      variant.product_id,
      variant.product_name,
      variant.variant_id,
      variant.variant_name,
      sum(variant.quantity_sold)::bigint as quantity_sold,
      sum(variant.revenue_kobo)::bigint as revenue_kobo
    from private.variant_sales as variant
    where variant.sale_date between p_from and p_to
    group by variant.product_id, variant.product_name, variant.variant_id, variant.variant_name
  ),
  addons as (
    select
      addon.addon_id,
      addon.addon_name,
      sum(addon.quantity_sold)::bigint as quantity_sold,
      sum(addon.revenue_kobo)::bigint as revenue_kobo
    from private.addon_sales as addon
    where addon.sale_date between p_from and p_to
    group by addon.addon_id, addon.addon_name
  ),
  zones as (
    select
      zone.delivery_zone_id,
      zone.delivery_zone_name,
      sum(zone.paid_orders)::bigint as paid_orders,
      sum(zone.revenue_kobo)::bigint as revenue_kobo,
      sum(zone.delivery_fee_kobo)::bigint as delivery_fee_kobo
    from private.delivery_zone_sales as zone
    where zone.sale_date between p_from and p_to
    group by zone.delivery_zone_id, zone.delivery_zone_name
  ),
  methods as (
    select
      method.payment_method,
      sum(method.paid_orders)::bigint as paid_orders,
      sum(method.revenue_kobo)::bigint as revenue_kobo
    from private.payment_method_sales as method
    where method.sale_date between p_from and p_to
    group by method.payment_method
  )
  select jsonb_build_object(
    'range', jsonb_build_object(
      'from', p_from,
      'to', p_to,
      'timezone', 'Africa/Lagos',
      'start_inclusive', (p_from::timestamp at time zone 'Africa/Lagos'),
      'end_exclusive', ((p_to + 1)::timestamp at time zone 'Africa/Lagos')
    ),
    'summary', (
      select jsonb_build_object(
        'revenue_kobo', summary.revenue_kobo::text,
        'paid_orders', summary.paid_orders,
        'average_order_value_kobo', case
          when summary.paid_orders = 0 then '0'
          else round(summary.revenue_kobo::numeric / summary.paid_orders)::bigint::text
        end,
        'items_sold', summary.items_sold
      )
      from summary
    ),
    'daily_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', daily.sale_date,
        'revenue_kobo', daily.revenue_kobo::text,
        'paid_orders', daily.paid_orders,
        'items_sold', daily.items_sold
      ) order by daily.sale_date)
      from daily
    ), '[]'::jsonb),
    'product_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', product.product_id,
        'product_name', product.product_name,
        'quantity_sold', product.quantity_sold,
        'revenue_kobo', product.revenue_kobo::text,
        'revenue_rank', product.revenue_rank,
        'quantity_rank', product.quantity_rank
      ) order by product.revenue_rank, product.product_name)
      from (
        select products.*,
          row_number() over (order by revenue_kobo desc, quantity_sold desc, product_name)::bigint as revenue_rank,
          row_number() over (order by quantity_sold desc, revenue_kobo desc, product_name)::bigint as quantity_rank
        from products
      ) as product
    ), '[]'::jsonb),
    'variant_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', variant.product_id,
        'product_name', variant.product_name,
        'variant_id', variant.variant_id,
        'variant_name', variant.variant_name,
        'quantity_sold', variant.quantity_sold,
        'revenue_kobo', variant.revenue_kobo::text
      ) order by variant.revenue_kobo desc, variant.quantity_sold desc, variant.product_name, variant.variant_name)
      from variants as variant
    ), '[]'::jsonb),
    'addon_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'addon_id', addon.addon_id,
        'addon_name', addon.addon_name,
        'quantity_sold', addon.quantity_sold,
        'revenue_kobo', addon.revenue_kobo::text
      ) order by addon.revenue_kobo desc, addon.quantity_sold desc, addon.addon_name)
      from addons as addon
    ), '[]'::jsonb),
    'delivery_zone_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'delivery_zone_id', zone.delivery_zone_id,
        'delivery_zone_name', zone.delivery_zone_name,
        'paid_orders', zone.paid_orders,
        'revenue_kobo', zone.revenue_kobo::text,
        'delivery_fee_kobo', zone.delivery_fee_kobo::text
      ) order by zone.revenue_kobo desc, zone.paid_orders desc, zone.delivery_zone_name)
      from zones as zone
    ), '[]'::jsonb),
    'payment_method_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'payment_method', method.payment_method,
        'paid_orders', method.paid_orders,
        'revenue_kobo', method.revenue_kobo::text,
        'revenue_share_percent', case
          when summary.revenue_kobo = 0 then 0
          else round((method.revenue_kobo::numeric * 100) / summary.revenue_kobo, 1)
        end
      ) order by method.revenue_kobo desc, method.payment_method)
      from methods as method
      cross join summary
    ), '[]'::jsonb)
  ) into result;

  return result || jsonb_build_object(
    'order_activity', (
      select jsonb_build_object(
        'total_orders',count(*),
        'cancelled_orders',count(*) filter (where fulfilment_status='cancelled'),
        'failed_payments',count(*) filter (where payment_status='failed')
      ) from public.orders
      where created_at >= (p_from::timestamp at time zone 'Africa/Lagos')
        and created_at < ((p_to+1)::timestamp at time zone 'Africa/Lagos')
    ),
    'order_type_sales', coalesce((
      select jsonb_agg(jsonb_build_object('order_type',t.order_type,'paid_orders',t.paid_orders,'revenue_kobo',t.revenue_kobo::text) order by t.order_type)
      from (select order_type,count(*) as paid_orders,sum(revenue_kobo)::bigint as revenue_kobo
        from private.analytics_eligible_sales where sale_date between p_from and p_to group by order_type) t
    ),'[]'::jsonb),
    -- Fixed meal plans: one row per plan (snapshot ID and name). Revenue is
    -- the verified order total, the same measure as order_type_sales.
    -- Meal Plan v2 (Cycle 11) adds the meals-total value, the discount given
    -- and the number of orders with allergy swaps. Costs and margins are
    -- never included.
    'meal_plan_sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'meal_plan_id', plan_sale.meal_plan_id,
        'meal_plan_name', plan_sale.meal_plan_name,
        'paid_orders', plan_sale.paid_orders,
        'revenue_kobo', plan_sale.revenue_kobo::text,
        'meals_total_kobo', plan_sale.meals_total_kobo::text,
        'discount_kobo', plan_sale.discount_kobo::text,
        'orders_with_swaps', plan_sale.orders_with_swaps
      ) order by plan_sale.revenue_kobo desc, plan_sale.paid_orders desc, plan_sale.meal_plan_name)
      from (
        select
          plan.meal_plan_id,
          plan.meal_plan_name,
          sum(plan.paid_orders)::bigint as paid_orders,
          sum(plan.revenue_kobo)::bigint as revenue_kobo,
          sum(plan.meals_total_kobo)::bigint as meals_total_kobo,
          sum(plan.discount_kobo)::bigint as discount_kobo,
          sum(plan.orders_with_swaps)::bigint as orders_with_swaps
        from private.meal_plan_sales as plan
        where plan.sale_date between p_from and p_to
        group by plan.meal_plan_id, plan.meal_plan_name
      ) as plan_sale
    ), '[]'::jsonb)
  );
end;
$$;

alter function public.get_admin_sales_analytics(date, date) owner to postgres;
revoke all on function public.get_admin_sales_analytics(date, date) from public, anon, authenticated;
grant execute on function public.get_admin_sales_analytics(date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Admin order list.
-- ---------------------------------------------------------------------------

drop function public.list_admin_orders(text, text, text, text, text, date, date, integer, integer);

create function public.list_admin_orders(
  p_search text default null,
  p_fulfilment_status text default null,
  p_payment_status text default null,
  p_payment_method text default null,
  p_order_type text default null,
  p_created_from date default null,
  p_created_to date default null,
  p_page integer default 1,
  p_page_size integer default 20
)
returns table (
  id uuid,
  order_reference text,
  customer_name text,
  customer_phone text,
  total_kobo bigint,
  payment_status text,
  payment_method text,
  fulfilment_status text,
  order_type text,
  created_at timestamptz,
  updated_at timestamptz,
  provider_reference text,
  meal_plan_name text,
  has_allergies boolean,
  meal_plan_substitution_count integer,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  normalized_search text := nullif(btrim(p_search), '');
  safe_page integer := greatest(coalesce(p_page, 1), 1);
  safe_page_size integer := least(greatest(coalesce(p_page_size, 20), 1), 100);
begin
  if not (select private.is_active_admin()) then
    raise exception using errcode = '42501', message = 'ADMIN_ACCESS_REQUIRED';
  end if;

  if p_created_from is not null and p_created_to is not null and p_created_from > p_created_to then
    raise exception using errcode = '22023', message = 'INVALID_ORDER_DATE_RANGE';
  end if;

  return query
  select
    order_row.id,
    order_row.order_reference,
    order_row.customer_name,
    order_row.customer_phone,
    order_row.total_kobo,
    order_row.payment_status,
    order_row.payment_method,
    order_row.fulfilment_status,
    order_row.order_type,
    order_row.created_at,
    order_row.updated_at,
    latest_payment.provider_reference,
    order_row.meal_plan_name,
    -- The kitchen must see free-text "other" allergies as well as listed ones.
    (
      cardinality(order_row.customer_allergies) > 0
      or nullif(btrim(order_row.customer_allergies_other), '') is not null
    ) as has_allergies,
    -- Meal Plan v2: swaps made for the customer's allergies (null before v2
    -- and on cart orders), for the Orders list "Allergy swaps" badge.
    order_row.meal_plan_substitution_count,
    count(*) over () as total_count
  from public.orders as order_row
  left join lateral (
    select payment.provider_reference
    from public.payments as payment
    where payment.order_id = order_row.id
    order by payment.created_at desc, payment.id desc
    limit 1
  ) as latest_payment on true
  where
    (p_fulfilment_status is null or order_row.fulfilment_status = p_fulfilment_status)
    and (p_payment_status is null or order_row.payment_status = p_payment_status)
    and (p_payment_method is null or order_row.payment_method = p_payment_method)
    and (p_order_type is null or order_row.order_type = p_order_type)
    and (p_created_from is null or order_row.created_at >= p_created_from::timestamptz)
    and (p_created_to is null or order_row.created_at < (p_created_to + 1)::timestamptz)
    and (
      normalized_search is null
      or order_row.order_reference ilike '%' || normalized_search || '%'
      or order_row.customer_name ilike '%' || normalized_search || '%'
      or order_row.customer_phone ilike '%' || normalized_search || '%'
      or exists (
        select 1
        from public.payments as searched_payment
        where searched_payment.order_id = order_row.id
          and searched_payment.provider_reference ilike '%' || normalized_search || '%'
      )
    )
  order by order_row.created_at desc, order_row.id desc
  limit safe_page_size
  offset (safe_page - 1) * safe_page_size;
end;
$$;

alter function public.list_admin_orders(text, text, text, text, text, date, date, integer, integer) owner to postgres;
revoke all on function public.list_admin_orders(text, text, text, text, text, date, date, integer, integer) from public, anon, authenticated;
grant execute on function public.list_admin_orders(text, text, text, text, text, date, date, integer, integer) to authenticated;

comment on function public.list_admin_orders(text, text, text, text, text, date, date, integer, integer) is
  'Returns a newest-first, filtered and paginated operational order projection, including the meal-plan name, whether allergies were declared and the Meal Plan v2 allergy-swap count, only to active Nuede admins.';

notify pgrst, 'reload schema';
