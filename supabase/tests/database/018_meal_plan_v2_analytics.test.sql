begin;

create extension if not exists pgtap with schema extensions;

select plan(29);

-- Meal Plan v2, Cycle 11: private.meal_plan_sales and get_admin_sales_analytics
-- report the discount given, the meals-total value and orders with allergy
-- swaps; list_admin_orders returns the swap count. Existing columns, guards
-- and privileges are unchanged, and no cost or margin data is exposed.

-- Structure: existing columns keep their names, types and order; new ones are appended.
select has_view('private', 'meal_plan_sales', 'meal-plan sales aggregate still exists');
select is(
  (select string_agg(column_name::text collate "default", ',' order by ordinal_position)
   from information_schema.columns where table_schema = 'private' and table_name = 'meal_plan_sales'),
  'sale_date,meal_plan_id,meal_plan_name,paid_orders,revenue_kobo,meals_total_kobo,discount_kobo,orders_with_swaps'::text,
  'existing columns are unchanged and the three aggregates are appended'
);
select col_type_is('private', 'meal_plan_sales', 'revenue_kobo', 'bigint', 'revenue stays integer kobo');
select col_type_is('private', 'meal_plan_sales', 'meals_total_kobo', 'bigint', 'meals total is integer kobo');
select col_type_is('private', 'meal_plan_sales', 'discount_kobo', 'bigint', 'discount given is integer kobo');
select col_type_is('private', 'meal_plan_sales', 'orders_with_swaps', 'bigint', 'orders with swaps is a count');
select ok(position('cost' in (select string_agg(column_name::text, ',') from information_schema.columns where table_schema = 'private' and table_name = 'meal_plan_sales')) = 0, 'no cost column is added');

-- Privileges match the previous view and functions.
select ok(not has_table_privilege('anon', 'private.meal_plan_sales', 'SELECT'), 'anon cannot read the meal-plan sales view');
select ok(not has_table_privilege('authenticated', 'private.meal_plan_sales', 'SELECT'), 'browser roles cannot read the meal-plan sales view');
select ok(not has_function_privilege('anon', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE'), 'anon still cannot run analytics');
select ok(has_function_privilege('authenticated', 'public.get_admin_sales_analytics(date,date)', 'EXECUTE'), 'authenticated can reach the guarded analytics RPC');
select ok((select prosecdef from pg_proc where oid = 'public.get_admin_sales_analytics(date,date)'::regprocedure), 'analytics RPC stays security definer');
select has_function('public', 'list_admin_orders', array['text', 'text', 'text', 'text', 'text', 'date', 'date', 'integer', 'integer'], 'admin order list keeps its signature');
select ok(not has_function_privilege('anon', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE'), 'anon still cannot list orders');
select ok(has_function_privilege('authenticated', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE'), 'authenticated can reach the guarded order list');

set local role authenticated;
select throws_ok(
  $$select public.get_admin_sales_analytics('2026-12-01', '2026-12-03')$$,
  '42501', 'ADMIN_ACCESS_REQUIRED',
  'an identity without an active admin row still cannot read analytics'
);
reset role;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '18900000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'c11-analytics-admin@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());
insert into public.admin_users (id, email, role, is_active)
values ('18900000-0000-4000-8000-000000000001', 'c11-analytics-admin@example.com', 'editor', true);

-- Two v2 plan orders (one with swaps), a pre-v2 plan order, an unpaid v2
-- order (not eligible) and a cart order. Discount = meals total − subtotal.
insert into public.orders (
  id, order_reference, order_type, customer_name, customer_phone, delivery_address,
  delivery_zone_id, delivery_zone_name, payment_method, payment_status, fulfilment_status,
  subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness,
  meal_plan_start_date, meal_plan_end_date, created_at, meal_plan_name,
  meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied,
  meal_plan_cost_total_kobo, meal_plan_pricing_flags, meal_plan_substitution_count
)
values
  ('18100000-0000-4000-8000-000000000001', 'NUE-C11-SWAPS', 'meal_plan', 'C11 Swaps', '08000001101', 'A Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 1917000, 400000, 2317000, 'unavailable', '2026-12-07', '2026-12-08', '2026-12-01T10:00:00Z', 'C11 Lean', 2130000, 213000, 1000, 1500000, '{}', 2),
  ('18100000-0000-4000-8000-000000000002', 'NUE-C11-NOSWAP', 'meal_plan', 'C11 No Swap', '08000001102', 'B Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 1000000, 400000, 1400000, 'unavailable', '2026-12-07', '2026-12-08', '2026-12-01T11:00:00Z', 'C11 Lean', 1000000, 0, 0, null, '{cost_missing}', 0),
  ('18100000-0000-4000-8000-000000000003', 'NUE-C11-LEGACY', 'meal_plan', 'C11 Legacy', '08000001103', 'C Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 2500000, 200000, 2700000, 'unavailable', '2026-12-07', '2026-12-08', '2026-12-01T12:00:00Z', 'C11 Old Plan', null, null, null, null, '{}', null),
  ('18100000-0000-4000-8000-000000000004', 'NUE-C11-UNPAID', 'meal_plan', 'C11 Unpaid', '08000001104', 'D Street', null, 'Zone', 'whatsapp', 'unpaid', 'pending', 900000, 0, 900000, 'unavailable', '2026-12-07', '2026-12-08', '2026-12-01T13:00:00Z', 'C11 Lean', 1000000, 100000, 1000, 600000, '{}', 3),
  ('18100000-0000-4000-8000-000000000005', 'NUE-C11-CART', 'cart', 'C11 Cart', '08000001105', 'E Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 500000, 100000, 600000, 'unavailable', null, null, '2026-12-01T14:00:00Z', null, null, null, null, null, '{}', null);

insert into public.payments (
  order_id, payment_method, provider, amount_kobo, status, provider_reference,
  verification_status, verified_at, provider_transaction_id, provider_status,
  provider_amount_kobo, provider_currency, last_event_at
)
values
  ('18100000-0000-4000-8000-000000000001', 'paystack', 'paystack', 2317000, 'paid', 'C11-SWAPS', 'verified', '2026-12-02T10:00:00Z', 18100001, 'success', 2317000, 'NGN', '2026-12-02T10:00:00Z'),
  ('18100000-0000-4000-8000-000000000002', 'paystack', 'paystack', 1400000, 'paid', 'C11-NOSWAP', 'verified', '2026-12-02T11:00:00Z', 18100002, 'success', 1400000, 'NGN', '2026-12-02T11:00:00Z'),
  ('18100000-0000-4000-8000-000000000003', 'paystack', 'paystack', 2700000, 'paid', 'C11-LEGACY', 'verified', '2026-12-02T12:00:00Z', 18100003, 'success', 2700000, 'NGN', '2026-12-02T12:00:00Z'),
  ('18100000-0000-4000-8000-000000000005', 'paystack', 'paystack', 600000, 'paid', 'C11-CART', 'verified', '2026-12-02T13:00:00Z', 18100005, 'success', 600000, 'NGN', '2026-12-02T13:00:00Z');

-- The view (read here as the migration owner, as the RPC does).
select is(
  (select format('%s|%s|%s|%s|%s', sum(paid_orders), sum(revenue_kobo), sum(meals_total_kobo), sum(discount_kobo), sum(orders_with_swaps))
   from private.meal_plan_sales where meal_plan_name = 'C11 Lean'),
  '2|3717000|3130000|213000|1'::text,
  'paid v2 orders aggregate revenue, meals total, discount and orders with swaps; the unpaid order is excluded'
);
select is(
  (select format('%s|%s|%s|%s|%s', sum(paid_orders), sum(revenue_kobo), sum(meals_total_kobo), sum(discount_kobo), sum(orders_with_swaps))
   from private.meal_plan_sales where meal_plan_name = 'C11 Old Plan'),
  '1|2700000|0|0|0'::text,
  'a pre-v2 plan order keeps its revenue and adds no meals total, discount or swaps'
);

set local request.jwt.claims = '{"sub":"18900000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select is(
  (select x->>'discount_kobo' from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') x where x->>'meal_plan_name' = 'C11 Lean'),
  '213000',
  'the RPC reports the discount given per plan as kobo text'
);
select is(
  (select x->>'meals_total_kobo' from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') x where x->>'meal_plan_name' = 'C11 Lean'),
  '3130000',
  'the RPC reports the meals-total value per plan'
);
select is(
  (select (x->>'orders_with_swaps')::integer from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') x where x->>'meal_plan_name' = 'C11 Lean'),
  1,
  'the RPC reports how many paid plan orders had allergy swaps'
);
select is(
  (select format('%s|%s', x->>'paid_orders', x->>'revenue_kobo') from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') x where x->>'meal_plan_name' = 'C11 Lean'),
  '2|3717000'::text,
  'existing per-plan paid orders and revenue are unchanged'
);
select is(
  (select string_agg(key collate "default", ',' order by key collate "default") from jsonb_object_keys((public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') -> 0) as key),
  'discount_kobo,meal_plan_id,meal_plan_name,meals_total_kobo,orders_with_swaps,paid_orders,revenue_kobo'::text,
  'each plan entry has exactly the existing keys plus the three new ones'
);
select is(
  (select x->>'discount_kobo' from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'meal_plan_sales') x where x->>'meal_plan_name' = 'C11 Old Plan'),
  '0',
  'a pre-v2 plan reports a zero discount, not null'
);
select is(
  (select (x->>'revenue_kobo')::bigint from jsonb_array_elements(public.get_admin_sales_analytics('2026-12-01', '2026-12-03') -> 'order_type_sales') x where x->>'order_type' = 'meal_plan'),
  6417000::bigint,
  'per-plan revenue still reconciles with the meal-plan order-type figure'
);
select ok(
  position('cost' in public.get_admin_sales_analytics('2026-12-01', '2026-12-03')::text) = 0
  and position('margin' in public.get_admin_sales_analytics('2026-12-01', '2026-12-03')::text) = 0,
  'no cost or margin data appears in the analytics payload'
);
select is(
  (select meal_plan_substitution_count from public.list_admin_orders(p_search => 'NUE-C11-SWAPS')),
  2,
  'the order list returns the allergy-swap count'
);
select is(
  (select meal_plan_substitution_count from public.list_admin_orders(p_search => 'NUE-C11-LEGACY')),
  null::integer,
  'pre-v2 plan orders return a null swap count'
);
select is(
  (select format('%s|%s', meal_plan_name, has_allergies) from public.list_admin_orders(p_search => 'NUE-C11-CART')),
  '|false'::text,
  'existing order-list columns are unchanged for cart orders'
);
reset role;

select * from finish();
rollback;
