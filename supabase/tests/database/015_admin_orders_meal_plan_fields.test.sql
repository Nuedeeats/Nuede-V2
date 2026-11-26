begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

-- Fixed meal plans, Cycle 4: list_admin_orders returns the plan name and
-- whether the customer declared allergies, with its existing guards intact.

select has_function('public', 'list_admin_orders', array['text', 'text', 'text', 'text', 'text', 'date', 'date', 'integer', 'integer'], 'admin order list keeps its signature');
select ok(not has_function_privilege('anon', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE'), 'anon still cannot list orders');
select ok(has_function_privilege('authenticated', 'public.list_admin_orders(text,text,text,text,text,date,date,integer,integer)', 'EXECUTE'), 'authenticated can reach the guarded list');

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '15900000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'orders-c4-admin@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());
insert into public.admin_users (id, email, role, is_active)
values ('15900000-0000-4000-8000-000000000001', 'orders-c4-admin@example.com', 'editor', true);

set local role service_role;
select public.create_order_atomic(
  '{"order_type":"meal_plan","customer_name":"C4 Plan Allergy","customer_phone":"08000001501","delivery_address":"15 Plan Street, Abuja",
    "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
    "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
    "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"C4 Lean",
    "customer_allergies":["dairy"],"allergy_acknowledged":true}'::jsonb,
  '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
);
select public.create_order_atomic(
  '{"order_type":"cart","customer_name":"C4 Cart Other","customer_phone":"08000001502","delivery_address":"15 Plan Street, Abuja",
    "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
    "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
    "customer_allergies_other":"Kiwi"}'::jsonb,
  '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100}]'::jsonb
);
select public.create_order_atomic(
  '{"order_type":"cart","customer_name":"C4 Cart None","customer_phone":"08000001503","delivery_address":"15 Plan Street, Abuja",
    "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
    "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
    "customer_allergies_other":"   "}'::jsonb,
  '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100}]'::jsonb
);
reset role;

set local request.jwt.claims = '{"sub":"15900000-0000-4000-8000-000000000002","role":"authenticated"}';
set local role authenticated;
select throws_ok(
  $$select * from public.list_admin_orders()$$,
  '42501', 'ADMIN_ACCESS_REQUIRED', 'a non-admin still cannot list orders'
);
reset role;

set local request.jwt.claims = '{"sub":"15900000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select results_eq(
  $$select meal_plan_name, has_allergies from public.list_admin_orders(p_search => 'C4 Plan Allergy')$$,
  $$values ('C4 Lean'::text, true)$$,
  'meal-plan rows return the plan name and a listed allergen sets has_allergies'
);
select results_eq(
  $$select meal_plan_name, has_allergies from public.list_admin_orders(p_search => 'C4 Cart Other')$$,
  $$values (null::text, true)$$,
  '"Other allergies" text alone sets has_allergies on a cart order'
);
select results_eq(
  $$select has_allergies from public.list_admin_orders(p_search => 'C4 Cart None')$$,
  $$values (false)$$,
  'blank or missing allergy answers do not set has_allergies'
);
select is(
  (select count(*)::integer from public.list_admin_orders(p_search => 'C4 ', p_order_type => 'meal_plan')),
  1,
  'order-type filter and search still apply'
);
select is(
  (select count(*)::integer from public.list_admin_orders(p_page_size => 1000)) <= 100,
  true,
  'page size is still capped at 100'
);
reset role;

select * from finish();

rollback;
