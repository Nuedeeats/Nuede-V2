-- Best sellers on the storefront home page.
--
-- The section is automatic by default: meals are ranked by quantity sold in
-- the last 30 days (Africa/Lagos business dates), from the same trusted sales
-- evidence as admin analytics (private.product_sales, which already excludes
-- meal-plan orders). An admin can override it by picking meals, which reuses
-- the existing public.products.is_featured flag. Any visible pick switches the
-- storefront to manual mode; clearing every pick returns it to automatic.
--
-- Sales data stays private. Guests can only call the function below, and it
-- returns meal ids with a rank: no quantities, revenue, dates or meals that
-- the public menu cannot already see.

-- is_featured existed but had no meaning until now, so any value already set
-- is leftover data. Start every environment in automatic mode.
update public.products set is_featured = false where is_featured;

create or replace function public.get_storefront_best_sellers(p_limit integer default 8)
returns table (product_id uuid, sales_rank integer)
language sql
stable
security definer
set search_path = ''
as $$
  with recent_sales as (
    select sale.product_id, sum(sale.quantity_sold)::bigint as quantity_sold
    from private.product_sales as sale
    where sale.product_id is not null
      and sale.sale_date >= (now() at time zone 'Africa/Lagos')::date - 29
    group by sale.product_id
  ),
  ranked as (
    select
      recent.product_id,
      row_number() over (
        order by recent.quantity_sold desc, product.sort_order, product.name, product.id
      )::integer as sales_rank
    from recent_sales as recent
    join public.products as product on product.id = recent.product_id
    join public.categories as category on category.id = product.category_id
    -- Same visibility as the public menu (products_public_select and the
    -- storefront's enabled-category join), so no private meal id can leak.
    where recent.quantity_sold > 0
      and product.status not in ('hidden', 'archived')
      and category.is_enabled
  )
  select ranked.product_id, ranked.sales_rank
  from ranked
  where ranked.sales_rank <= least(greatest(coalesce(p_limit, 8), 1), 24)
  order by ranked.sales_rank;
$$;

alter function public.get_storefront_best_sellers(integer) owner to postgres;
revoke all on function public.get_storefront_best_sellers(integer) from public, anon, authenticated;
grant execute on function public.get_storefront_best_sellers(integer) to anon, authenticated, service_role;

comment on function public.get_storefront_best_sellers(integer) is
  'Public best-seller ranking: ids and ranks of menu-visible meals by quantity sold in the last 30 Lagos days. Exposes no quantities or revenue.';

notify pgrst, 'reload schema';
