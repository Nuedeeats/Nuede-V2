-- Fixed meal plans, Cycle 4: admin order list fields.
--
-- Adds meal_plan_name and has_allergies to public.list_admin_orders so the
-- Orders list can mark meal-plan rows and orders with declared allergies.
--
-- Rebuilt from its only definition (20260903000400_enable_admin_order_management.sql).
-- The arguments, active-admin check, date-range validation, filters, search,
-- newest-first order, page-size cap of 100 and grants are unchanged. Adding
-- result columns changes the function's return type, which CREATE OR REPLACE
-- cannot do, so the function is dropped and recreated in this transaction.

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
  'Returns a newest-first, filtered and paginated operational order projection, including the meal-plan name and whether allergies were declared, only to active Nuede admins.';
