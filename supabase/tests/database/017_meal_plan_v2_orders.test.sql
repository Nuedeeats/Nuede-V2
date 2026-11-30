begin;

create extension if not exists pgtap with schema extensions;

select no_plan();

-- Meal Plan v2, Cycle 9: order persistence and the publish guard.
-- Fixtures are written as the migration owner, outside RLS.
set local request.jwt.claims = '{}';

-- ---------------------------------------------------------------------------
-- Structure.
-- ---------------------------------------------------------------------------
select ok(
  not exists (
    select 1 from pg_constraint
    where conrelid = 'public.meal_plans'::regclass and conname = 'meal_plans_visible_price_required'
  ),
  'a visible plan no longer needs its own price'
);
select ok(
  col_description('public.meal_plans'::regclass,
    (select attnum from pg_attribute where attrelid = 'public.meal_plans'::regclass and attname = 'price_kobo'))
    like 'DEPRECATED%',
  'the plan price column is documented as deprecated'
);
select ok(not has_function_privilege('anon', 'public.create_order_atomic(jsonb,jsonb)', 'EXECUTE'), 'guests still cannot persist orders');
select ok(not has_function_privilege('authenticated', 'public.create_order_atomic(jsonb,jsonb)', 'EXECUTE'), 'signed-in clients still cannot persist orders');
select ok(has_function_privilege('service_role', 'public.create_order_atomic(jsonb,jsonb)', 'EXECUTE'), 'the backend can persist orders');

-- ---------------------------------------------------------------------------
-- Catalog fixtures.
-- ---------------------------------------------------------------------------
insert into public.categories (id, name, slug, is_enabled, sort_order)
values ('17000000-0000-4000-8000-000000000001', 'MP2 Test Meals', 'mp2-test-meals', true, 917);

insert into public.products (id, category_id, product_type, name, slug, price_kobo, status, allergens, allergens_confirmed, meal_slots)
values
  ('17100000-0000-4000-8000-000000000001', '17000000-0000-4000-8000-000000000001', 'standard', 'MP2 Creamy Chicken', 'mp2-creamy-chicken', 500000, 'available', '{dairy}', true, '{lunch}'),
  ('17100000-0000-4000-8000-000000000002', '17000000-0000-4000-8000-000000000001', 'standard', 'MP2 Chicken Salad', 'mp2-chicken-salad', 450000, 'available', '{}', true, '{lunch}'),
  ('17100000-0000-4000-8000-000000000003', '17000000-0000-4000-8000-000000000001', 'standard', 'MP2 Pending Meal', 'mp2-pending-meal', null, 'price_pending', '{}', true, '{}');

insert into public.products (id, category_id, product_type, name, slug, status, requires_variant_selection, allergens_confirmed)
values ('17100000-0000-4000-8000-000000000004', '17000000-0000-4000-8000-000000000001', 'grouped', 'MP2 Bowl', 'mp2-bowl', 'hidden', true, true);

insert into public.product_variants (id, product_id, name, price_kobo, status, allergens, allergens_confirmed)
values
  ('17200000-0000-4000-8000-000000000001', '17100000-0000-4000-8000-000000000004', 'Rice', 600000, 'available', '{}', true),
  ('17200000-0000-4000-8000-000000000002', '17100000-0000-4000-8000-000000000004', 'Unpriced', null, 'hidden', '{}', true);

update public.products set status = 'available' where id = '17100000-0000-4000-8000-000000000004';

-- Plan 1: lunch + dinner, one day, every meal priced. Plan 2: an unpriced
-- standard meal. Plan 3: an unpriced (hidden) option of a grouped meal.
insert into public.meal_plans (id, slug, name, duration_days, included_slots, status, price_kobo)
values
  ('17300000-0000-4000-8000-000000000001', 'mp2-priced-plan', 'MP2 Priced Plan', 1, '{lunch,dinner}', 'hidden', null),
  ('17300000-0000-4000-8000-000000000002', 'mp2-unpriced-meal', 'MP2 Unpriced Meal', 1, '{lunch}', 'hidden', 900000),
  ('17300000-0000-4000-8000-000000000003', 'mp2-unpriced-option', 'MP2 Unpriced Option', 1, '{dinner}', 'hidden', null);

insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id)
values
  ('17300000-0000-4000-8000-000000000001', 1, 'lunch', '17100000-0000-4000-8000-000000000001', null),
  ('17300000-0000-4000-8000-000000000001', 1, 'dinner', '17100000-0000-4000-8000-000000000004', '17200000-0000-4000-8000-000000000001'),
  ('17300000-0000-4000-8000-000000000002', 1, 'lunch', '17100000-0000-4000-8000-000000000003', null),
  ('17300000-0000-4000-8000-000000000003', 1, 'dinner', '17100000-0000-4000-8000-000000000004', '17200000-0000-4000-8000-000000000002');

-- ---------------------------------------------------------------------------
-- Publish guard.
-- ---------------------------------------------------------------------------
select lives_ok(
  $$update public.meal_plans set status = 'available' where id = '17300000-0000-4000-8000-000000000001'$$,
  'a complete, confirmed plan publishes without price_kobo'
);
select lives_ok(
  $$update public.meal_plans set status = 'sold_out' where id = '17300000-0000-4000-8000-000000000001'$$,
  'an unpriced plan can be marked sold out'
);
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '17300000-0000-4000-8000-000000000002'$$,
  '23514', 'Set a price for every meal in this plan before publishing.',
  'a plan with an unpriced standard meal cannot publish, even with a plan price'
);
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '17300000-0000-4000-8000-000000000003'$$,
  '23514', 'Set a price for every meal in this plan before publishing.',
  'a plan with an unpriced scheduled option cannot publish'
);
select is(
  private.meal_plan_publish_problem('17300000-0000-4000-8000-000000000002', 900000, 1, '{lunch}'),
  'Set a price for every meal in this plan before publishing.',
  'the plan price no longer satisfies the guard'
);
select is(
  private.meal_plan_publish_problem('17300000-0000-4000-8000-000000000001', null, 1, '{lunch,dinner}'),
  null,
  'a priced schedule needs no plan price'
);
select throws_ok(
  $$select public.save_meal_plan_schedule('17300000-0000-4000-8000-000000000001', 1, '{lunch}',
      '[{"day_number":1,"meal_slot":"lunch","product_id":"17100000-0000-4000-8000-000000000003","variant_id":null}]'::jsonb)$$,
  '42501', null, 'the schedule RPC is still admin-only'
);
select is(
  (select count(*)::integer from public.meal_plans where id in ('17300000-0000-4000-8000-000000000002', '17300000-0000-4000-8000-000000000003') and status = 'hidden'),
  2,
  'plans with unpriced meals stay hidden'
);

-- ---------------------------------------------------------------------------
-- Order persistence.
-- ---------------------------------------------------------------------------
set local role service_role;

-- A swapped, discounted plan order: dairy chicken swapped for the salad.
select lives_ok(
  $$select public.create_order_atomic(
    '{
      "order_type":"meal_plan", "customer_name":"MP2 Swap Customer", "customer_phone":"08000001700",
      "customer_email":null, "delivery_address":"17 Plan Street, Abuja", "delivery_landmark":null,
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001", "delivery_zone_name":"Gwarimpa",
      "payment_method":"whatsapp", "subtotal_kobo":945000, "delivery_fee_kobo":180000, "total_kobo":1125000,
      "total_calories":null, "total_protein_g":null, "total_carbohydrates_g":null, "total_fat_g":null,
      "nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02", "meal_plan_end_date":"2026-12-02",
      "meal_plan_id":"17300000-0000-4000-8000-000000000001", "meal_plan_name":"MP2 Priced Plan",
      "customer_goal":null, "customer_allergies":["dairy"], "customer_allergies_other":null, "allergy_acknowledged":false,
      "meal_plan_meals_total_kobo":1050000, "meal_plan_discount_kobo":105000, "meal_plan_discount_bps_applied":1000,
      "meal_plan_cost_total_kobo":600000, "meal_plan_pricing_flags":[], "meal_plan_substitution_count":1
    }'::jsonb,
    '[
      {"product_id":"17100000-0000-4000-8000-000000000002","variant_id":null,"product_name":"MP2 Chicken Salad","variant_name":null,
       "unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,"calories":null,"protein_g":null,"carbohydrates_g":null,"fat_g":null,
       "scheduled_for":"2026-12-02","meal_slot":"lunch","addons":[],
       "replaced_product_id":"17100000-0000-4000-8000-000000000001","replaced_variant_id":null,
       "replaced_product_name":"MP2 Creamy Chicken","replaced_variant_name":null,"substitution_allergens":["dairy"]},
      {"product_id":"17100000-0000-4000-8000-000000000004","variant_id":"17200000-0000-4000-8000-000000000001","product_name":"MP2 Bowl","variant_name":"Rice",
       "unit_base_price_kobo":600000,"quantity":1,"line_total_kobo":600000,"calories":null,"protein_g":null,"carbohydrates_g":null,"fat_g":null,
       "scheduled_for":"2026-12-02","meal_slot":"dinner","addons":[],
       "replaced_product_id":null,"replaced_variant_id":null,"replaced_product_name":null,"replaced_variant_name":null,"substitution_allergens":[]}
    ]'::jsonb
  )$$,
  'a swapped, discounted meal-plan order is stored'
);
select results_eq(
  $$select subtotal_kobo, meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied,
           meal_plan_cost_total_kobo, meal_plan_pricing_flags, meal_plan_substitution_count
    from public.orders where customer_phone = '08000001700'$$,
  $$values (945000::bigint, 1050000::bigint, 105000::bigint, 1000, 600000::bigint, '{}'::text[], 1)$$,
  'the pricing snapshot is stored'
);
select results_eq(
  $$select item.meal_slot, item.unit_base_price_kobo, item.replaced_product_id, item.replaced_product_name, item.substitution_allergens
    from public.order_items as item join public.orders as o on o.id = item.order_id
    where o.customer_phone = '08000001700' order by item.meal_slot desc$$,
  $$values ('lunch'::text, 450000::bigint, '17100000-0000-4000-8000-000000000001'::uuid, 'MP2 Creamy Chicken'::text, '{dairy}'::text[]),
           ('dinner'::text, 600000::bigint, null::uuid, null::text, '{}'::text[])$$,
  'the swap fields and each meal''s own price are stored'
);

-- A margin-capped order with flags and a missing-cost order.
select lives_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Flags","customer_phone":"08000001701","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":1100000,"delivery_fee_kobo":0,"total_kobo":1100000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "meal_plan_meals_total_kobo":1100000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,
      "meal_plan_cost_total_kobo":null,"meal_plan_pricing_flags":["cost_missing"],"meal_plan_substitution_count":0}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":1100000,"quantity":1,"line_total_kobo":1100000,"scheduled_for":"2026-12-02","meal_slot":"lunch","substitution_allergens":[]}]'::jsonb
  )$$,
  'a full-price order flagged cost_missing is stored'
);
select is(
  (select meal_plan_pricing_flags from public.orders where customer_phone = '08000001701'),
  '{cost_missing}'::text[],
  'pricing flags are stored'
);

-- Rejections: nothing is persisted for any of them.
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Bad Discount","customer_phone":"08000001702","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":900000,"delivery_fee_kobo":0,"total_kobo":900000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "meal_plan_meals_total_kobo":1000000,"meal_plan_discount_kobo":50000,"meal_plan_discount_bps_applied":500,
      "meal_plan_pricing_flags":[],"meal_plan_substitution_count":0}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":1000000,"quantity":1,"line_total_kobo":1000000,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', 'The meal-plan discount must equal the meals total minus the subtotal.',
  'an inconsistent discount is rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Bad Count","customer_phone":"08000001703","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "customer_allergies":["dairy"],
      "meal_plan_meals_total_kobo":450000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,
      "meal_plan_pricing_flags":[],"meal_plan_substitution_count":0}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,
       "scheduled_for":"2026-12-02","meal_slot":"lunch","replaced_product_id":"17100000-0000-4000-8000-000000000001",
       "replaced_product_name":"MP2 Creamy Chicken","substitution_allergens":["dairy"]}]'::jsonb
  )$$,
  '23514', 'The meal-plan swap count must match the swapped lines.',
  'a swap count that disagrees with the lines is rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Undeclared","customer_phone":"08000001704","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "customer_allergies":["egg"],
      "meal_plan_meals_total_kobo":450000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,
      "meal_plan_pricing_flags":[],"meal_plan_substitution_count":1}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,
       "scheduled_for":"2026-12-02","meal_slot":"lunch","replaced_product_id":"17100000-0000-4000-8000-000000000001",
       "replaced_product_name":"MP2 Creamy Chicken","substitution_allergens":["dairy"]}]'::jsonb
  )$$,
  '23514', 'A swap can only name allergens the customer declared.',
  'a swap reason the customer never declared is rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Same Meal","customer_phone":"08000001705","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":500000,"delivery_fee_kobo":0,"total_kobo":500000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "customer_allergies":["dairy"],
      "meal_plan_meals_total_kobo":500000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,
      "meal_plan_pricing_flags":[],"meal_plan_substitution_count":1}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000001","product_name":"MP2 Creamy Chicken","unit_base_price_kobo":500000,"quantity":1,"line_total_kobo":500000,
       "scheduled_for":"2026-12-02","meal_slot":"lunch","replaced_product_id":"17100000-0000-4000-8000-000000000001",
       "replaced_product_name":"MP2 Creamy Chicken","substitution_allergens":["dairy"]}]'::jsonb
  )$$,
  '23514', 'A swapped line must name the meal it replaced, and differ from it.',
  'a "swap" to the same meal is rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 No Snapshot","customer_phone":"08000001706","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "customer_allergies":["dairy"]}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,
       "scheduled_for":"2026-12-02","meal_slot":"lunch","replaced_product_id":"17100000-0000-4000-8000-000000000001",
       "replaced_product_name":"MP2 Creamy Chicken","substitution_allergens":["dairy"]}]'::jsonb
  )$$,
  '23514', 'The meal-plan swap count must match the swapped lines.',
  'swapped lines without the pricing snapshot are rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"cart","customer_name":"MP2 Cart Swap","customer_phone":"08000001707","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable"}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,
       "replaced_product_id":"17100000-0000-4000-8000-000000000001","replaced_product_name":"MP2 Creamy Chicken"}]'::jsonb
  )$$,
  '23514', 'Only meal-plan lines can record a meal swap.',
  'a cart line cannot record a swap'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"cart","customer_name":"MP2 Cart Pricing","customer_phone":"08000001708","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_meals_total_kobo":450000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,"meal_plan_substitution_count":0}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000}]'::jsonb
  )$$,
  '23514', null,
  'a cart order cannot carry a meal-plan pricing snapshot'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Scalar Flags","customer_phone":"08000001709","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "meal_plan_pricing_flags":"cost_missing"}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '22023', 'Meal-plan pricing flags must be an array.',
  'scalar pricing flags are rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP2 Unknown Flag","customer_phone":"08000001710","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":0,"total_kobo":450000,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP2 Priced Plan",
      "meal_plan_meals_total_kobo":450000,"meal_plan_discount_kobo":0,"meal_plan_discount_bps_applied":0,
      "meal_plan_pricing_flags":["free_lunch"],"meal_plan_substitution_count":0}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', null,
  'unknown pricing flags are rejected'
);
reset role;

select is(
  (select count(*)::integer from public.orders where customer_phone between '08000001702' and '08000001710'),
  0,
  'no rejected order left a row behind'
);

-- Cart orders are unchanged: no v2 fields, nothing swapped.
set local role service_role;
select lives_ok(
  $$select public.create_order_atomic(
    '{"order_type":"cart","customer_name":"MP2 Cart","customer_phone":"08000001711","delivery_address":"17 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Gwarimpa","payment_method":"whatsapp",
      "subtotal_kobo":450000,"delivery_fee_kobo":180000,"total_kobo":630000,"nutrition_completeness":"unavailable"}'::jsonb,
    '[{"product_id":"17100000-0000-4000-8000-000000000002","product_name":"MP2 Chicken Salad","unit_base_price_kobo":450000,"quantity":1,"line_total_kobo":450000,"addons":[]}]'::jsonb
  )$$,
  'a cart order still persists without any Meal Plan v2 field'
);
reset role;
select results_eq(
  $$select o.meal_plan_meals_total_kobo, o.meal_plan_pricing_flags, item.replaced_product_name, item.substitution_allergens
    from public.orders as o join public.order_items as item on item.order_id = o.id
    where o.customer_phone = '08000001711'$$,
  $$values (null::bigint, '{}'::text[], null::text, '{}'::text[])$$,
  'a cart order stores empty Meal Plan v2 fields'
);

select * from finish();
rollback;
