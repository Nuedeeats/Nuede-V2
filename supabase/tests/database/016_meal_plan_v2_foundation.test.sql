begin;

create extension if not exists pgtap with schema extensions;

select no_plan();

-- Start with no end-user identity: fixtures are written as the migration owner.
set local request.jwt.claims = '{}';

-- ---------------------------------------------------------------------------
-- Structure.
-- ---------------------------------------------------------------------------
select has_column('public', 'products', 'meal_slots', 'meals carry swap slots');
select col_type_is('public', 'products', 'meal_slots', 'text[]', 'meal slots are a text array');
select col_not_null('public', 'products', 'meal_slots', 'meal slots are never null');
select is(
  (select column_default::text from information_schema.columns
   where table_schema = 'public' and table_name = 'products' and column_name = 'meal_slots'),
  '''{}''::text[]'::text,
  'meal slots default to empty'
);

select has_table('public', 'meal_costs', 'cost price table exists');
select col_type_is('public', 'meal_costs', 'cost_kobo', 'bigint', 'costs are integer kobo');
select col_not_null('public', 'meal_costs', 'cost_kobo', 'a cost row always has a cost');
select has_column('public', 'meal_costs', 'updated_at', 'costs record when they changed');
select has_column('public', 'meal_costs', 'updated_by', 'costs record who changed them');

select has_table('public', 'meal_plan_pricing_settings', 'pricing settings table exists');
select col_type_is('public', 'meal_plan_pricing_settings', 'discount_bps', 'integer', 'discount is integer basis points');
select col_type_is('public', 'meal_plan_pricing_settings', 'min_margin_bps', 'integer', 'margin is integer basis points');
select col_type_is('public', 'meal_plan_pricing_settings', 'min_price_per_meal_kobo', 'bigint', 'minimum price is integer kobo');
select col_is_null('public', 'meal_plan_pricing_settings', 'min_price_per_meal_kobo', 'minimum price is optional');
-- information_schema text is collation "C"; pin "default" so pgTAP's record
-- comparison with the VALUES list can pick a collation (Cycle 12 fix, 42P22).
select results_eq(
  $$select column_name::text collate "default", column_default::text collate "default" from information_schema.columns
    where table_schema = 'public' and table_name = 'meal_plan_pricing_settings'
      and column_name in ('discount_bps', 'min_margin_bps', 'min_price_per_meal_kobo')
    order by column_name$$,
  $$values ('discount_bps', '0'), ('min_margin_bps', '0'), ('min_price_per_meal_kobo', null::text)$$,
  'pricing rules default to off'
);

select col_type_is('public', 'orders', 'meal_plan_meals_total_kobo', 'bigint', 'orders snapshot the meals total');
select col_type_is('public', 'orders', 'meal_plan_discount_kobo', 'bigint', 'orders snapshot the discount');
select col_type_is('public', 'orders', 'meal_plan_discount_bps_applied', 'integer', 'orders snapshot the applied basis points');
select col_type_is('public', 'orders', 'meal_plan_cost_total_kobo', 'bigint', 'orders snapshot the cost total');
select col_type_is('public', 'orders', 'meal_plan_pricing_flags', 'text[]', 'orders snapshot pricing flags');
select col_not_null('public', 'orders', 'meal_plan_pricing_flags', 'pricing flags are never null');
select col_type_is('public', 'orders', 'meal_plan_substitution_count', 'integer', 'orders snapshot the swap count');
select col_type_is('public', 'order_items', 'replaced_product_id', 'uuid', 'lines record the replaced meal');
select col_type_is('public', 'order_items', 'replaced_variant_id', 'uuid', 'lines record the replaced option');
select col_type_is('public', 'order_items', 'replaced_product_name', 'text', 'lines snapshot the replaced meal name');
select col_type_is('public', 'order_items', 'replaced_variant_name', 'text', 'lines snapshot the replaced option name');
select col_type_is('public', 'order_items', 'substitution_allergens', 'text[]', 'lines record why they were swapped');
select col_not_null('public', 'order_items', 'substitution_allergens', 'swap allergens are never null');

select ok(
  (select bool_and(rowsecurity) from pg_tables
   where schemaname = 'public' and tablename in ('meal_costs', 'meal_plan_pricing_settings')),
  'both new tables enforce RLS'
);
select ok(
  not exists (
    select 1 from pg_publication_tables
    where schemaname = 'public' and tablename in ('meal_costs', 'meal_plan_pricing_settings')
  ),
  'neither cost nor pricing data is published to Realtime'
);
select is(
  (select count(*)::integer from information_schema.view_table_usage
   where table_schema = 'public' and table_name in ('meal_costs', 'meal_plan_pricing_settings')),
  0,
  'no view reads cost or pricing data'
);
select is(
  (select count(*)::integer from information_schema.view_column_usage
   where table_schema = 'public'
     and ((table_name = 'orders' and column_name in ('meal_plan_meals_total_kobo', 'meal_plan_discount_kobo', 'meal_plan_discount_bps_applied',
                               'meal_plan_cost_total_kobo', 'meal_plan_pricing_flags', 'meal_plan_substitution_count'))
       or (table_name = 'order_items' and column_name in ('replaced_product_id', 'replaced_variant_id',
           'replaced_product_name', 'replaced_variant_name', 'substitution_allergens')))),
  0,
  'no view exposes the new order snapshot fields'
);

select has_trigger('public', 'meal_costs', 'meal_costs_validate_target', 'cost targets are validated');
select has_trigger('public', 'meal_costs', 'meal_costs_write_audit', 'cost changes are audited');
select has_trigger('public', 'meal_plan_pricing_settings', 'meal_plan_pricing_settings_prevent_delete', 'the pricing singleton cannot be deleted');
select has_trigger('public', 'meal_plan_pricing_settings', 'meal_plan_pricing_settings_write_audit', 'pricing changes are audited');

-- ---------------------------------------------------------------------------
-- Singleton and seeded local values (10% discount, 20% margin, no minimum).
-- ---------------------------------------------------------------------------
select is((select count(*)::integer from public.meal_plan_pricing_settings), 1, 'exactly one pricing settings row exists');
select results_eq(
  $$select discount_bps, min_margin_bps, min_price_per_meal_kobo from public.meal_plan_pricing_settings$$,
  $$values (1000, 2000, null::bigint)$$,
  'local seed sets 10% discount, 20% minimum margin and no minimum price'
);
select ok(
  (select count(*) from public.meal_costs) > 0
  and exists (
    select 1 from public.products as product
    where product.product_type = 'standard' and product.status = 'available'
      and not exists (select 1 from public.meal_costs as cost where cost.product_id = product.id)
  ),
  'local seed costs most meals but leaves an available meal without a cost'
);
select ok(
  exists (select 1 from public.products where cardinality(meal_slots) > 0),
  'local seed tags meals with swap slots'
);

select throws_ok($$delete from public.meal_plan_pricing_settings$$, '23514', 'The meal-plan pricing settings cannot be deleted.', 'the singleton cannot be deleted');
select throws_ok($$insert into public.meal_plan_pricing_settings (id) values (true)$$, '23505', null, 'the singleton cannot be duplicated');
select throws_ok($$insert into public.meal_plan_pricing_settings (id) values (false)$$, '23514', null, 'a second keyed row is rejected');

select throws_ok($$update public.meal_plan_pricing_settings set discount_bps = 5001$$, '23514', null, 'a discount above 50% is rejected');
select throws_ok($$update public.meal_plan_pricing_settings set discount_bps = -1$$, '23514', null, 'a negative discount is rejected');
select throws_ok($$update public.meal_plan_pricing_settings set min_margin_bps = 9001$$, '23514', null, 'a margin above 90% is rejected');
select throws_ok($$update public.meal_plan_pricing_settings set min_margin_bps = -1$$, '23514', null, 'a negative margin is rejected');
select throws_ok($$update public.meal_plan_pricing_settings set min_price_per_meal_kobo = -1$$, '23514', null, 'a negative minimum price is rejected');
select lives_ok($$update public.meal_plan_pricing_settings set discount_bps = 5000, min_margin_bps = 9000, min_price_per_meal_kobo = 0$$, 'boundary values are accepted');
update public.meal_plan_pricing_settings set discount_bps = 1000, min_margin_bps = 2000, min_price_per_meal_kobo = null;

-- ---------------------------------------------------------------------------
-- Catalog fixtures.
-- ---------------------------------------------------------------------------
insert into public.categories (id, name, slug, is_enabled, sort_order)
values ('16000000-0000-4000-8000-000000000001', 'MPv2 Test Meals', 'mpv2-test-meals', true, 916);

insert into public.products (id, category_id, product_type, name, slug, price_kobo, status, meal_slots)
values
  ('16100000-0000-4000-8000-000000000001', '16000000-0000-4000-8000-000000000001', 'standard', 'MPv2 Standard A', 'mpv2-standard-a', 500000, 'available', '{}'),
  ('16100000-0000-4000-8000-000000000002', '16000000-0000-4000-8000-000000000001', 'standard', 'MPv2 Standard B', 'mpv2-standard-b', 400000, 'available', '{snack}'),
  ('16100000-0000-4000-8000-000000000004', '16000000-0000-4000-8000-000000000001', 'standard', 'MPv2 Standard D', 'mpv2-standard-d', 300000, 'available', '{}');

insert into public.products (id, category_id, product_type, name, slug, status, requires_variant_selection)
values ('16100000-0000-4000-8000-000000000003', '16000000-0000-4000-8000-000000000001', 'grouped', 'MPv2 Grouped', 'mpv2-grouped', 'hidden', true);

insert into public.product_variants (id, product_id, name, price_kobo, status)
values
  ('16200000-0000-4000-8000-000000000001', '16100000-0000-4000-8000-000000000003', 'MPv2 Option 1', 600000, 'available'),
  ('16200000-0000-4000-8000-000000000002', '16100000-0000-4000-8000-000000000003', 'MPv2 Option 2', 650000, 'available');

-- ---------------------------------------------------------------------------
-- Meal slot checks.
-- ---------------------------------------------------------------------------
select throws_ok($$update public.products set meal_slots = '{brunch}' where id = '16100000-0000-4000-8000-000000000004'$$, '23514', null, 'unknown slot keys are rejected');
select throws_ok($$update public.products set meal_slots = '{lunch,lunch}' where id = '16100000-0000-4000-8000-000000000004'$$, '23514', null, 'duplicate slot keys are rejected');
select throws_ok($$update public.products set meal_slots = array[null]::text[] where id = '16100000-0000-4000-8000-000000000004'$$, '23514', null, 'null slot entries are rejected');
select lives_ok($$update public.products set meal_slots = '{breakfast,snack}' where id = '16100000-0000-4000-8000-000000000004'$$, 'known slot keys are accepted');
update public.products set meal_slots = '{}' where id = '16100000-0000-4000-8000-000000000004';

-- ---------------------------------------------------------------------------
-- Backfill from existing schedules.
-- ---------------------------------------------------------------------------
insert into public.meal_plans (id, slug, name, duration_days, included_slots, status)
values ('16300000-0000-4000-8000-000000000001', 'mpv2-backfill-plan', 'MPv2 Backfill Plan', 2, '{breakfast,lunch,dinner}', 'hidden');

insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id)
values
  ('16300000-0000-4000-8000-000000000001', 1, 'dinner', '16100000-0000-4000-8000-000000000001', null),
  ('16300000-0000-4000-8000-000000000001', 1, 'breakfast', '16100000-0000-4000-8000-000000000001', null),
  ('16300000-0000-4000-8000-000000000001', 2, 'breakfast', '16100000-0000-4000-8000-000000000001', null),
  ('16300000-0000-4000-8000-000000000001', 2, 'lunch', '16100000-0000-4000-8000-000000000002', null),
  ('16300000-0000-4000-8000-000000000001', 1, 'lunch', '16100000-0000-4000-8000-000000000003', '16200000-0000-4000-8000-000000000001');

select ok(private.backfill_product_meal_slots() >= 3, 'the backfill tags every scheduled meal');
select results_eq(
  $$select id, meal_slots from public.products
    where id in ('16100000-0000-4000-8000-000000000001', '16100000-0000-4000-8000-000000000002',
                 '16100000-0000-4000-8000-000000000003', '16100000-0000-4000-8000-000000000004')
    order by id$$,
  $$values
    ('16100000-0000-4000-8000-000000000001'::uuid, '{breakfast,dinner}'::text[]),
    ('16100000-0000-4000-8000-000000000002'::uuid, '{lunch,snack}'::text[]),
    ('16100000-0000-4000-8000-000000000003'::uuid, '{lunch}'::text[]),
    ('16100000-0000-4000-8000-000000000004'::uuid, '{}'::text[])$$,
  'slots come from schedules in canonical order, keep existing tags and skip unscheduled meals'
);
select is(private.backfill_product_meal_slots(), 0, 'running the backfill again changes nothing');
select ok(
  not has_function_privilege('authenticated', 'private.backfill_product_meal_slots()', 'EXECUTE')
  and not has_function_privilege('anon', 'private.backfill_product_meal_slots()', 'EXECUTE'),
  'clients cannot run the backfill'
);
select is(
  (select count(*)::integer from public.admin_audit_log where entity_id = '16100000-0000-4000-8000-000000000001'),
  0,
  'the backfill writes no audit rows without an admin actor'
);

-- ---------------------------------------------------------------------------
-- Cost table rules (as the migration owner).
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000004', -1)$$,
  '23514', null, 'negative costs are rejected'
);
select throws_ok(
  $$insert into public.meal_costs (product_id, variant_id, cost_kobo) values ('16100000-0000-4000-8000-000000000003', '16200000-0000-4000-8000-000000000001', 100)$$,
  '23514', null, 'a cost row cannot name both a meal and an option'
);
select throws_ok(
  $$insert into public.meal_costs (cost_kobo) values (100)$$,
  '23514', null, 'a cost row must name a meal or an option'
);
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000003', 100)$$,
  '23514', 'Grouped meals are costed per option. Enter a cost for each option instead.', 'grouped meals cannot be costed as a whole'
);
select lives_ok(
  $$insert into public.meal_costs (variant_id, cost_kobo) values ('16200000-0000-4000-8000-000000000002', 300000)$$,
  'grouped meal options can be costed'
);
select throws_ok(
  $$insert into public.meal_costs (variant_id, cost_kobo) values ('16200000-0000-4000-8000-000000000002', 310000)$$,
  '23505', null, 'an option has at most one cost'
);
select lives_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000004', 0)$$,
  'a zero cost is accepted for a standard meal'
);
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000004', 1)$$,
  '23505', null, 'a meal has at most one cost'
);
select is(
  (select updated_by from public.meal_costs where product_id = '16100000-0000-4000-8000-000000000004'),
  null::uuid,
  'writes without an admin identity are not attributed'
);
delete from public.product_variants where id = '16200000-0000-4000-8000-000000000002';
select is(
  (select count(*)::integer from public.meal_costs where variant_id = '16200000-0000-4000-8000-000000000002'),
  0,
  'deleting an option deletes its cost'
);

-- ---------------------------------------------------------------------------
-- Personas.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-0000-0000-000000000000', '16900000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'mpv2-admin@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-000000000000', '16900000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'mpv2-editor@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-000000000000', '16900000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'mpv2-inactive@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());
insert into public.admin_users (id, email, role, is_active)
values
  ('16900000-0000-4000-8000-000000000001', 'mpv2-admin@example.com', 'admin', true),
  ('16900000-0000-4000-8000-000000000002', 'mpv2-editor@example.com', 'editor', true),
  ('16900000-0000-4000-8000-000000000003', 'mpv2-inactive@example.com', 'owner', false);
-- 16900000-...-004 is a signed-in customer with no admin record.

-- ---------------------------------------------------------------------------
-- Guests.
-- ---------------------------------------------------------------------------
select ok(not has_table_privilege('anon', 'public.meal_costs', 'SELECT'), 'guests have no cost read grant');
select ok(not has_table_privilege('anon', 'public.meal_costs', 'INSERT'), 'guests have no cost insert grant');
select ok(not has_table_privilege('anon', 'public.meal_plan_pricing_settings', 'SELECT'), 'guests have no pricing read grant');
select ok(not has_table_privilege('anon', 'public.meal_plan_pricing_settings', 'UPDATE'), 'guests have no pricing update grant');
select ok(has_column_privilege('anon', 'public.products', 'meal_slots', 'SELECT'), 'guests may read meal slots');
select ok(has_column_privilege('anon', 'public.products', 'allergens_confirmed', 'SELECT'), 'guests may read meal allergen confirmation');
select ok(has_column_privilege('anon', 'public.product_variants', 'allergens_confirmed', 'SELECT'), 'guests may read option allergen confirmation');

set local role anon;
select throws_ok($$select * from public.meal_costs$$, '42501', null, 'guests cannot read costs');
select throws_ok($$select * from public.meal_plan_pricing_settings$$, '42501', null, 'guests cannot read pricing settings');
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000001', 1)$$,
  '42501', null, 'guests cannot write costs'
);
select throws_ok($$update public.meal_plan_pricing_settings set discount_bps = 0$$, '42501', null, 'guests cannot change pricing settings');
select throws_ok($$delete from public.meal_costs$$, '42501', null, 'guests cannot remove costs');
select is(
  (select meal_slots from public.products where id = '16100000-0000-4000-8000-000000000001'),
  '{breakfast,dinner}'::text[],
  'guests read meal slots like allergens'
);
reset role;

-- ---------------------------------------------------------------------------
-- Signed-in non-admin and inactive admin: no reads, no writes.
-- ---------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"16900000-0000-4000-8000-000000000004","role":"authenticated"}';
set local role authenticated;
select is((select count(*)::integer from public.meal_costs), 0, 'a signed-in non-admin reads no costs');
select is((select count(*)::integer from public.meal_plan_pricing_settings), 0, 'a signed-in non-admin reads no pricing settings');
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000001', 1)$$,
  '42501', null, 'a signed-in non-admin cannot add costs'
);
update public.meal_plan_pricing_settings set discount_bps = 1;
update public.meal_costs set cost_kobo = 1;
delete from public.meal_costs;
reset role;

set local request.jwt.claims = '{"sub":"16900000-0000-4000-8000-000000000003","role":"authenticated"}';
set local role authenticated;
select is((select count(*)::integer from public.meal_costs), 0, 'an inactive admin reads no costs');
select is((select count(*)::integer from public.meal_plan_pricing_settings), 0, 'an inactive admin reads no pricing settings');
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000001', 1)$$,
  '42501', null, 'an inactive admin cannot add costs'
);
update public.meal_plan_pricing_settings set discount_bps = 2;
update public.meal_costs set cost_kobo = 2;
delete from public.meal_costs;
reset role;

set local request.jwt.claims = '{}';
select is((select discount_bps from public.meal_plan_pricing_settings), 1000, 'non-admin and inactive updates did not change pricing settings');
select ok(
  (select count(*) from public.meal_costs) > 0 and not exists (select 1 from public.meal_costs where cost_kobo in (1, 2)),
  'non-admin and inactive writes did not change or remove costs'
);

-- ---------------------------------------------------------------------------
-- Active editor (A11): may read, may not change.
-- ---------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"16900000-0000-4000-8000-000000000002","role":"authenticated"}';
set local role authenticated;
select ok((select count(*) from public.meal_costs) > 0, 'an active editor can read costs');
select is((select discount_bps from public.meal_plan_pricing_settings), 1000, 'an active editor can read pricing settings');
select throws_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000001', 1)$$,
  '42501', null, 'an active editor cannot add costs (same roles as checkout settings)'
);
update public.meal_plan_pricing_settings set discount_bps = 3;
reset role;
set local request.jwt.claims = '{}';
select is((select discount_bps from public.meal_plan_pricing_settings), 1000, 'an active editor cannot change pricing settings');

-- ---------------------------------------------------------------------------
-- Active admin: full access, attributed and audited.
-- ---------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"16900000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;
select ok((select count(*) from public.meal_costs) > 0, 'an active admin can read costs');
select lives_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000001', 320000)$$,
  'an active admin can add a cost'
);
select lives_ok(
  $$update public.meal_costs set cost_kobo = 330000 where product_id = '16100000-0000-4000-8000-000000000001'$$,
  'an active admin can change a cost'
);
select throws_ok(
  $$update public.meal_costs set product_id = '16100000-0000-4000-8000-000000000002' where product_id = '16100000-0000-4000-8000-000000000001'$$,
  '42501', null, 'a cost row cannot be moved to another meal'
);
select throws_ok(
  $$update public.meal_costs set updated_by = '16900000-0000-4000-8000-000000000002' where product_id = '16100000-0000-4000-8000-000000000001'$$,
  '42501', null, 'cost attribution cannot be forged'
);
select lives_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000002', 250000)$$,
  'an active admin can add a second cost'
);
select lives_ok(
  $$delete from public.meal_costs where product_id = '16100000-0000-4000-8000-000000000002'$$,
  'an active admin can remove a cost'
);
select lives_ok(
  $$update public.meal_plan_pricing_settings set discount_bps = 1250, min_margin_bps = 2500, min_price_per_meal_kobo = 150000 where id$$,
  'an active admin can change pricing settings'
);
select throws_ok(
  $$update public.meal_plan_pricing_settings set updated_by = '16900000-0000-4000-8000-000000000002'$$,
  '42501', null, 'pricing attribution cannot be forged'
);
select throws_ok($$delete from public.meal_plan_pricing_settings$$, '42501', null, 'an active admin cannot delete the pricing singleton');
select lives_ok(
  $$update public.products set meal_slots = '{breakfast,lunch,dinner}' where id = '16100000-0000-4000-8000-000000000001'$$,
  'an active admin can change meal slots'
);
reset role;
set local request.jwt.claims = '{}';

select results_eq(
  $$select cost_kobo, updated_by from public.meal_costs where product_id = '16100000-0000-4000-8000-000000000001'$$,
  $$values (330000::bigint, '16900000-0000-4000-8000-000000000001'::uuid)$$,
  'cost changes are attributed to the signed-in admin'
);
select results_eq(
  $$select discount_bps, min_margin_bps, min_price_per_meal_kobo, updated_by from public.meal_plan_pricing_settings$$,
  $$values (1250, 2500, 150000::bigint, '16900000-0000-4000-8000-000000000001'::uuid)$$,
  'pricing changes are stored and attributed to the signed-in admin'
);

select results_eq(
  $$select action, previous_values->>'cost_kobo', new_values->>'cost_kobo', new_values->>'product_id'
    from public.admin_audit_log
    where admin_user_id = '16900000-0000-4000-8000-000000000001' and entity_type = 'meal_cost'
      and coalesce(new_values, previous_values)->>'product_id' = '16100000-0000-4000-8000-000000000001'
    order by created_at, action desc$$,
  $$values
    ('meal_cost_set'::text, null::text, '320000'::text, '16100000-0000-4000-8000-000000000001'::text),
    ('meal_cost_changed', '320000', '330000', '16100000-0000-4000-8000-000000000001')$$,
  'adding and changing a cost are audited'
);
select is(
  (select previous_values->>'cost_kobo' from public.admin_audit_log
   where admin_user_id = '16900000-0000-4000-8000-000000000001' and action = 'meal_cost_removed'),
  '250000',
  'removing a cost is audited with its previous value'
);
select results_eq(
  $$select previous_values, new_values from public.admin_audit_log
    where admin_user_id = '16900000-0000-4000-8000-000000000001' and action = 'meal_plan_pricing_changed'$$,
  $$values (
    '{"discount_bps":1000,"min_margin_bps":2000,"min_price_per_meal_kobo":null}'::jsonb,
    '{"discount_bps":1250,"min_margin_bps":2500,"min_price_per_meal_kobo":150000}'::jsonb
  )$$,
  'pricing changes are audited with previous and new values'
);
select results_eq(
  $$select action, previous_values->'meal_slots', new_values->'meal_slots' from public.admin_audit_log
    where admin_user_id = '16900000-0000-4000-8000-000000000001' and entity_id = '16100000-0000-4000-8000-000000000001'$$,
  $$values ('product_updated'::text, '["breakfast","dinner"]'::jsonb, '["breakfast","lunch","dinner"]'::jsonb)$$,
  'meal slot edits are audited'
);
select is(
  (select count(*)::integer from public.admin_audit_log
   where admin_user_id in ('16900000-0000-4000-8000-000000000002', '16900000-0000-4000-8000-000000000003')),
  0,
  'denied writes leave no audit rows'
);

-- The backend has no admin identity: its writes are allowed but not audited.
set local request.jwt.claims = '{"role":"service_role"}';
set local role service_role;
select lives_ok(
  $$insert into public.meal_costs (product_id, cost_kobo) values ('16100000-0000-4000-8000-000000000002', 200000)$$,
  'the backend can write costs'
);
reset role;
set local request.jwt.claims = '{}';
select is(
  (select count(*)::integer from public.admin_audit_log
   where entity_type = 'meal_cost' and new_values->>'product_id' = '16100000-0000-4000-8000-000000000002'
     and action = 'meal_cost_set' and admin_user_id is distinct from '16900000-0000-4000-8000-000000000001'),
  0,
  'no audit row is written without an admin actor'
);

-- ---------------------------------------------------------------------------
-- Order snapshot fields.
-- ---------------------------------------------------------------------------
select lives_ok(
  $$insert into public.orders (order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness)
    values ('T16-CART-1', 'cart', 'MPv2 Cart', '08000001600', '16 Test Street', 'Central', 'whatsapp', 500000, 0, 500000, 'unavailable')$$,
  'a cart order without the new fields is accepted'
);
select results_eq(
  $$select meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied, meal_plan_cost_total_kobo,
           meal_plan_pricing_flags, meal_plan_substitution_count
    from public.orders where order_reference = 'T16-CART-1'$$,
  $$values (null::bigint, null::bigint, null::integer, null::bigint, '{}'::text[], null::integer)$$,
  'new order fields default to null and empty'
);
select lives_ok(
  $$insert into public.orders (id, order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness,
      meal_plan_start_date, meal_plan_end_date, meal_plan_name)
    values ('16500000-0000-4000-8000-000000000001', 'T16-PLAN-OLD', 'meal_plan', 'MPv2 Old Plan', '08000001601', '16 Test Street',
      'Central', 'whatsapp', 2500000, 0, 2500000, 'unavailable', '2026-12-07', '2026-12-11', 'Old Plan')$$,
  'a historical-shaped meal-plan order (no pricing breakdown) is accepted'
);
select lives_ok(
  $$insert into public.orders (id, order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness,
      meal_plan_start_date, meal_plan_end_date, meal_plan_name,
      meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied, meal_plan_cost_total_kobo,
      meal_plan_pricing_flags, meal_plan_substitution_count)
    values ('16500000-0000-4000-8000-000000000002', 'T16-PLAN-NEW', 'meal_plan', 'MPv2 New Plan', '08000001602', '16 Test Street',
      'Central', 'whatsapp', 4750000, 0, 4750000, 'unavailable', '2026-12-07', '2026-12-11', 'New Plan',
      5000000, 250000, 500, 3800000, '{discount_capped_by_margin}', 1)$$,
  'a consistent v2 meal-plan pricing snapshot is accepted'
);
select lives_ok(
  $$insert into public.orders (order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness,
      meal_plan_start_date, meal_plan_end_date, meal_plan_name,
      meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied, meal_plan_cost_total_kobo,
      meal_plan_pricing_flags, meal_plan_substitution_count)
    values ('T16-PLAN-NOCOST', 'meal_plan', 'MPv2 No Cost', '08000001603', '16 Test Street',
      'Central', 'whatsapp', 5000000, 0, 5000000, 'unavailable', '2026-12-07', '2026-12-11', 'New Plan',
      5000000, 0, 0, null, '{cost_missing}', 0)$$,
  'a snapshot with a missing cost and no discount is accepted'
);

select throws_ok(
  $$insert into public.orders (order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness,
      meal_plan_meals_total_kobo, meal_plan_discount_kobo, meal_plan_discount_bps_applied, meal_plan_substitution_count)
    values ('T16-BAD-1', 'cart', 'MPv2 Bad', '08000001604', '16 Test Street', 'Central', 'whatsapp', 500000, 0, 500000, 'unavailable',
      500000, 0, 0, 0)$$,
  '23514', null, 'cart orders cannot carry meal-plan pricing'
);
select throws_ok(
  $$insert into public.orders (order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_name, payment_method, subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness, meal_plan_pricing_flags)
    values ('T16-BAD-2', 'cart', 'MPv2 Bad', '08000001605', '16 Test Street', 'Central', 'whatsapp', 500000, 0, 500000, 'unavailable',
      '{cost_missing}')$$,
  '23514', null, 'cart orders cannot carry pricing flags'
);
select throws_ok(
  $$update public.orders set meal_plan_discount_kobo = 250001 where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'the discount must equal meals total minus subtotal'
);
select throws_ok(
  $$update public.orders set meal_plan_discount_kobo = null where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'a pricing snapshot cannot be partial'
);
select throws_ok(
  $$update public.orders set meal_plan_pricing_flags = '{cost_missing}', meal_plan_meals_total_kobo = null,
      meal_plan_discount_kobo = null, meal_plan_discount_bps_applied = null, meal_plan_cost_total_kobo = null,
      meal_plan_substitution_count = null
    where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'flags require a pricing snapshot'
);
select throws_ok(
  $$update public.orders set meal_plan_cost_total_kobo = -1 where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'a negative cost total is rejected'
);
select throws_ok(
  $$update public.orders set meal_plan_substitution_count = -1 where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'a negative swap count is rejected'
);
select throws_ok(
  $$update public.orders set meal_plan_discount_bps_applied = -1 where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'negative applied basis points are rejected'
);
select throws_ok(
  $$update public.orders set meal_plan_pricing_flags = '{free_lunch}' where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'unknown pricing flags are rejected'
);
select throws_ok(
  $$update public.orders set meal_plan_pricing_flags = '{discount_capped_by_margin,discount_capped_by_margin}' where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'duplicate pricing flags are rejected'
);
select throws_ok(
  $$update public.orders set meal_plan_pricing_flags = '{cost_missing}' where order_reference = 'T16-PLAN-NEW'$$,
  '23514', null, 'cost_missing requires a null cost total'
);

-- Order items.
select lives_ok(
  $$insert into public.order_items (order_id, product_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot)
    values ('16500000-0000-4000-8000-000000000001', '16100000-0000-4000-8000-000000000001', 'MPv2 Standard A', 500000, 1, 500000, '2026-12-07', 'lunch')$$,
  'a historical-shaped line without swap fields is accepted'
);
select lives_ok(
  $$insert into public.order_items (id, order_id, product_id, product_name, unit_base_price_kobo, quantity, line_total_kobo,
      scheduled_for, meal_slot, replaced_product_id, replaced_variant_id, replaced_product_name, replaced_variant_name, substitution_allergens)
    values ('16600000-0000-4000-8000-000000000001', '16500000-0000-4000-8000-000000000002', '16100000-0000-4000-8000-000000000002',
      'MPv2 Standard B', 400000, 1, 400000, '2026-12-07', 'lunch',
      '16100000-0000-4000-8000-000000000004', null, 'MPv2 Standard D', null, '{dairy,egg}')$$,
  'a consistent swapped line is accepted'
);
select lives_ok(
  $$insert into public.order_items (order_id, product_id, product_name, unit_base_price_kobo, quantity, line_total_kobo,
      scheduled_for, meal_slot, replaced_product_id, replaced_variant_id, replaced_product_name, replaced_variant_name)
    values ('16500000-0000-4000-8000-000000000002', '16100000-0000-4000-8000-000000000002', 'MPv2 Standard B', 400000, 1, 400000,
      '2026-12-08', 'lunch', '16100000-0000-4000-8000-000000000003', '16200000-0000-4000-8000-000000000001', 'MPv2 Grouped', 'MPv2 Option 1')$$,
  'a line swapped because its meal was unconfirmed may name no allergen'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot, replaced_product_id)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', '16100000-0000-4000-8000-000000000004')$$,
  '23514', null, 'a replaced meal id needs its name'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot,
      replaced_product_name, replaced_variant_id)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', 'MPv2 Grouped', '16200000-0000-4000-8000-000000000001')$$,
  '23514', null, 'a replaced option id needs its name'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot, replaced_variant_name)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', 'Option')$$,
  '23514', null, 'a replaced option needs a replaced meal'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot, substitution_allergens)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', '{dairy}')$$,
  '23514', null, 'swap allergens appear only on swapped lines'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot,
      replaced_product_name, substitution_allergens)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', 'Y', '{milk}')$$,
  '23514', null, 'unknown swap allergens are rejected'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo, scheduled_for, meal_slot,
      replaced_product_name, substitution_allergens)
    values ('16500000-0000-4000-8000-000000000002', 'X', 1, 1, 1, '2026-12-09', 'lunch', ' ', '{dairy}')$$,
  '23514', null, 'a blank replaced name is rejected'
);
select throws_ok(
  $$insert into public.order_items (order_id, product_name, unit_base_price_kobo, quantity, line_total_kobo,
      replaced_product_name, substitution_allergens)
    values ('16500000-0000-4000-8000-000000000001', 'X', 1, 1, 1, 'Y', '{dairy}')$$,
  '23514', null, 'only scheduled meal-plan lines can be swapped'
);

delete from public.meal_costs where product_id = '16100000-0000-4000-8000-000000000004';
delete from public.products where id = '16100000-0000-4000-8000-000000000004';
select results_eq(
  $$select replaced_product_id, replaced_product_name, substitution_allergens from public.order_items
    where id = '16600000-0000-4000-8000-000000000001'$$,
  $$values (null::uuid, 'MPv2 Standard D'::text, '{dairy,egg}'::text[])$$,
  'deleting a replaced meal keeps the swap snapshot'
);

select * from finish();

rollback;
