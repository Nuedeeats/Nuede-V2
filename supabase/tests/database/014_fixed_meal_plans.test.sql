begin;

create extension if not exists pgtap with schema extensions;

select no_plan();

-- ---------------------------------------------------------------------------
-- Structure and the five seeded plans.
-- ---------------------------------------------------------------------------
select has_table('public', 'meal_plans', 'meal plans table exists');
select has_table('public', 'meal_plan_items', 'meal plan schedule table exists');
select has_function('public', 'save_meal_plan_schedule', array['uuid', 'integer', 'text[]', 'jsonb'], 'atomic schedule save exists');
select has_trigger('public', 'meal_plans', 'meal_plans_guard_publication', 'plans have a publish guard');
select has_trigger('public', 'meal_plan_items', 'meal_plan_items_validate', 'schedule items are validated');
select has_trigger('public', 'meal_plans', 'meal_plans_write_audit', 'plan writes are audited');
select has_column('public', 'products', 'allergens', 'meals carry allergens');
select has_column('public', 'products', 'allergens_confirmed', 'meals carry allergen confirmation');
select has_column('public', 'product_variants', 'allergens', 'options carry allergens');
select has_column('public', 'product_variants', 'allergens_confirmed', 'options carry allergen confirmation');
select ok((select bool_and(rowsecurity) from pg_tables where schemaname = 'public' and tablename in ('meal_plans', 'meal_plan_items')), 'both new tables enforce RLS');
select ok(
  not exists (select 1 from pg_publication where pubname = 'supabase_realtime')
  or (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('meal_plans', 'meal_plan_items')) = 2,
  'both new tables are published to Realtime'
);

select results_eq(
  $$select slug, name, goal_keys, status, price_kobo, duration_days, included_slots, sort_order
    from public.meal_plans where slug like 'nuede-%' order by sort_order$$,
  $$values
    ('nuede-lean', 'Nuede Lean', '{lose_weight}'::text[], 'hidden', null::bigint, 5, '{breakfast,lunch,dinner}'::text[], 10),
    ('nuede-build', 'Nuede Build', '{build_muscle}'::text[], 'hidden', null::bigint, 5, '{breakfast,lunch,dinner}'::text[], 20),
    ('nuede-gain', 'Nuede Gain', '{gain_weight}'::text[], 'hidden', null::bigint, 5, '{breakfast,lunch,dinner}'::text[], 30),
    ('nuede-balance', 'Nuede Balance', '{maintain_weight}'::text[], 'hidden', null::bigint, 5, '{breakfast,lunch,dinner}'::text[], 40),
    ('nuede-nourish', 'Nuede Nourish', '{eat_better}'::text[], 'hidden', null::bigint, 5, '{breakfast,lunch,dinner}'::text[], 50)$$,
  'the five fixed plans start hidden, unpriced, 5 days, breakfast/lunch/dinner'
);
select is(
  (select description from public.meal_plans where slug = 'nuede-build'),
  'Designed for people who want to build muscle and support recovery through balanced meals with adequate protein and energy.',
  'plan descriptions are the client''s verbatim text'
);

-- ---------------------------------------------------------------------------
-- Catalog fixtures (inserted as the migration owner, outside RLS).
-- ---------------------------------------------------------------------------
insert into public.categories (id, name, slug, is_enabled, sort_order)
values ('14000000-0000-4000-8000-000000000001', 'Meal Plan Test Meals', 'meal-plan-test-meals', true, 900);

insert into public.products (id, category_id, product_type, name, slug, price_kobo, status, allergens, allergens_confirmed)
values
  ('14100000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000001', 'standard', 'MP Dairy Bowl', 'mp-dairy-bowl', 500000, 'available', '{dairy}', true),
  ('14100000-0000-4000-8000-000000000002', '14000000-0000-4000-8000-000000000001', 'standard', 'MP Unreviewed Bowl', 'mp-unreviewed-bowl', 400000, 'available', '{}', false);

insert into public.products (id, category_id, product_type, name, slug, status, requires_variant_selection, allergens_confirmed)
values
  ('14100000-0000-4000-8000-000000000003', '14000000-0000-4000-8000-000000000001', 'grouped', 'MP Grouped Meal', 'mp-grouped-meal', 'hidden', true, true),
  ('14100000-0000-4000-8000-000000000004', '14000000-0000-4000-8000-000000000001', 'grouped', 'MP Other Group', 'mp-other-group', 'hidden', true, true);

insert into public.product_variants (id, product_id, name, price_kobo, status, allergens, allergens_confirmed)
values
  ('14200000-0000-4000-8000-000000000001', '14100000-0000-4000-8000-000000000003', 'Egg option', 600000, 'available', '{egg}', true),
  ('14200000-0000-4000-8000-000000000002', '14100000-0000-4000-8000-000000000004', 'Other option', 600000, 'available', '{}', true);

update public.products set status = 'available'
where id in ('14100000-0000-4000-8000-000000000003', '14100000-0000-4000-8000-000000000004');

-- ---------------------------------------------------------------------------
-- Allergen array checks.
-- ---------------------------------------------------------------------------
select is((select allergens_confirmed from public.products where slug = 'peppered-sesame-chicken'), false, 'existing meals start unconfirmed');
select is((select allergens from public.products where slug = 'peppered-sesame-chicken'), '{}'::text[], 'existing meals start with no allergens');
select lives_ok($$update public.products set allergens = '{peanut,sesame}' where id = '14100000-0000-4000-8000-000000000002'$$, 'known allergen keys are accepted');
select throws_ok($$update public.products set allergens = '{dairy,dairy}' where id = '14100000-0000-4000-8000-000000000002'$$, '23514', null, 'duplicate meal allergens are rejected');
select throws_ok($$update public.products set allergens = '{milk}' where id = '14100000-0000-4000-8000-000000000002'$$, '23514', null, 'unknown meal allergens are rejected');
select throws_ok($$update public.products set allergens = array[null]::text[] where id = '14100000-0000-4000-8000-000000000002'$$, '23514', null, 'null allergen entries are rejected');
select throws_ok($$update public.product_variants set allergens = '{egg,egg}' where id = '14200000-0000-4000-8000-000000000001'$$, '23514', null, 'duplicate option allergens are rejected');
select throws_ok($$update public.product_variants set allergens = '{nuts}' where id = '14200000-0000-4000-8000-000000000001'$$, '23514', null, 'unknown option allergens are rejected');
update public.products set allergens = '{}' where id = '14100000-0000-4000-8000-000000000002';

-- ---------------------------------------------------------------------------
-- Plan constraints.
-- ---------------------------------------------------------------------------
select throws_ok($$insert into public.meal_plans (slug, name, goal_keys) values ('mp-bad-goal', 'Bad', '{get_rich}')$$, '23514', null, 'unknown goal keys are rejected');
select throws_ok($$insert into public.meal_plans (slug, name, duration_days) values ('mp-too-long', 'Long', 15)$$, '23514', null, 'plans longer than 14 days are rejected');
select throws_ok($$insert into public.meal_plans (slug, name, duration_days) values ('mp-too-short', 'Short', 0)$$, '23514', null, 'plans shorter than one day are rejected');
select throws_ok($$insert into public.meal_plans (slug, name, included_slots) values ('mp-no-slots', 'Empty', '{}')$$, '23514', null, 'a plan needs at least one slot');
select throws_ok($$insert into public.meal_plans (slug, name, included_slots) values ('mp-bad-slot', 'Brunch', '{brunch}')$$, '23514', null, 'unknown slots are rejected');
select throws_ok($$insert into public.meal_plans (slug, name) values ('Bad Slug', 'Bad slug')$$, '23514', null, 'slugs use the product slug format');
select throws_ok($$insert into public.meal_plans (slug, name) values ('nuede-lean', 'Duplicate')$$, '23505', null, 'slugs are unique');
select throws_ok($$insert into public.meal_plans (slug, name, tagline) values ('mp-long-tagline', 'Tag', repeat('x', 121))$$, '23514', null, 'taglines are at most 120 characters');

insert into public.meal_plans (id, slug, name, duration_days, included_slots, status)
values ('14300000-0000-4000-8000-000000000001', 'mp-test-plan', 'MP Test Plan', 2, '{lunch,dinner}', 'hidden');

-- ---------------------------------------------------------------------------
-- Item validation trigger.
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id) values ('14300000-0000-4000-8000-000000000001', 3, 'lunch', '14100000-0000-4000-8000-000000000001')$$,
  '23514', 'Day 3 is outside this 2-day plan.', 'items must fall within the plan length'
);
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id) values ('14300000-0000-4000-8000-000000000001', 1, 'breakfast', '14100000-0000-4000-8000-000000000001')$$,
  '23514', 'This plan does not include breakfast.', 'items must use an included slot'
);
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id) values ('14300000-0000-4000-8000-000000000001', 1, 'lunch', '14100000-0000-4000-8000-000000000001', '14200000-0000-4000-8000-000000000001')$$,
  '23514', null, 'a standard meal cannot name an option'
);
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id) values ('14300000-0000-4000-8000-000000000001', 1, 'dinner', '14100000-0000-4000-8000-000000000003')$$,
  '23514', 'Choose an option for this meal.', 'a grouped meal must name an option'
);
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id) values ('14300000-0000-4000-8000-000000000001', 1, 'dinner', '14100000-0000-4000-8000-000000000003', '14200000-0000-4000-8000-000000000002')$$,
  '23514', 'The chosen option does not belong to this meal.', 'the option must belong to the meal'
);
select lives_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id, variant_id) values
    ('14300000-0000-4000-8000-000000000001', 1, 'lunch', '14100000-0000-4000-8000-000000000001', null),
    ('14300000-0000-4000-8000-000000000001', 1, 'dinner', '14100000-0000-4000-8000-000000000003', '14200000-0000-4000-8000-000000000001'),
    ('14300000-0000-4000-8000-000000000001', 2, 'lunch', '14100000-0000-4000-8000-000000000001', null)$$,
  'valid standard and grouped items are accepted'
);
select throws_ok(
  $$insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id) values ('14300000-0000-4000-8000-000000000001', 1, 'lunch', '14100000-0000-4000-8000-000000000001')$$,
  '23505', null, 'each day and slot has at most one meal'
);
select throws_ok(
  $$delete from public.products where id = '14100000-0000-4000-8000-000000000001'$$,
  -- ON DELETE RESTRICT reports restrict_violation (23001), not 23503.
  '23001', null, 'a meal used in a plan cannot be deleted'
);
select throws_ok(
  $$update public.meal_plans set duration_days = 1 where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', null, 'shrinking a plan cannot strand scheduled meals'
);

-- ---------------------------------------------------------------------------
-- Publish guard.
-- ---------------------------------------------------------------------------
-- Meal Plan v2 (Cycle 9, 20261130000200): the plan's own price is deprecated
-- and no longer checked; every scheduled meal must be priced instead (017).
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Fill every meal before publishing: 3 of 4 filled.', 'an unpriced, incomplete plan is stopped by the schedule rule'
);
update public.meal_plans set price_kobo = 2500000 where id = '14300000-0000-4000-8000-000000000001';
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Fill every meal before publishing: 3 of 4 filled.', 'an incomplete plan cannot be published'
);
select throws_ok(
  $$update public.meal_plans set status = 'sold_out' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Fill every meal before publishing: 3 of 4 filled.', 'an incomplete plan cannot be marked sold out either'
);
insert into public.meal_plan_items (meal_plan_id, day_number, meal_slot, product_id)
values ('14300000-0000-4000-8000-000000000001', 2, 'dinner', '14100000-0000-4000-8000-000000000002');
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Confirm the allergen information for every meal in this plan before publishing.', 'unconfirmed meal allergens block publishing'
);
update public.products set allergens_confirmed = true where id = '14100000-0000-4000-8000-000000000002';
update public.product_variants set allergens_confirmed = false where id = '14200000-0000-4000-8000-000000000001';
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Confirm the allergen information for every meal in this plan before publishing.', 'unconfirmed option allergens block publishing'
);
update public.product_variants set allergens_confirmed = true where id = '14200000-0000-4000-8000-000000000001';
select lives_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000001'$$,
  'a priced, complete, confirmed plan can be published'
);
select lives_ok(
  $$update public.meal_plans set price_kobo = null where id = '14300000-0000-4000-8000-000000000001'$$,
  'a published plan may drop its deprecated price (Meal Plan v2)'
);
update public.meal_plans set price_kobo = 2500000 where id = '14300000-0000-4000-8000-000000000001';
select throws_ok(
  $$delete from public.meal_plan_items where meal_plan_id = '14300000-0000-4000-8000-000000000001' and day_number = 2 and meal_slot = 'dinner'$$,
  '23514', null, 'a published plan''s meals cannot be removed directly'
);
select throws_ok(
  $$update public.meal_plans set included_slots = '{lunch,dinner,snack}' where id = '14300000-0000-4000-8000-000000000001'$$,
  '23514', 'Fill every meal before publishing: 4 of 6 filled.', 'adding a slot to a published plan requires filling it'
);
select lives_ok(
  $$update public.meal_plans set tagline = 'Two test days' where id = '14300000-0000-4000-8000-000000000001'$$,
  'text edits on a published plan are allowed'
);

-- ---------------------------------------------------------------------------
-- Personas.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '14900000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'meal-plan-admin@example.com', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());
insert into public.admin_users (id, email, role, is_active)
values ('14900000-0000-4000-8000-000000000001', 'meal-plan-admin@example.com', 'editor', true);

-- ---------------------------------------------------------------------------
-- Atomic schedule save.
-- ---------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.save_meal_plan_schedule(uuid,integer,text[],jsonb)', 'EXECUTE'), 'guests cannot call the schedule save');
select ok(has_function_privilege('authenticated', 'public.save_meal_plan_schedule(uuid,integer,text[],jsonb)', 'EXECUTE'), 'signed-in callers reach the admin-checked schedule save');

set local request.jwt.claims = '{"sub":"14900000-0000-4000-8000-000000000002","role":"authenticated"}';
set local role authenticated;
select throws_ok(
  $$select public.save_meal_plan_schedule('14300000-0000-4000-8000-000000000001', 1, '{lunch}', '[]'::jsonb)$$,
  '42501', null, 'a signed-in non-admin cannot save a schedule'
);
reset role;

set local request.jwt.claims = '{"sub":"14900000-0000-4000-8000-000000000001","role":"authenticated"}';
set local role authenticated;

select throws_ok(
  $$select public.save_meal_plan_schedule(
    (select id from public.meal_plans where slug = 'nuede-lean'), 5, '{breakfast,lunch,dinner}',
    '[{"day_number":1,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null},
      {"day_number":6,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null}]'::jsonb)$$,
  '23514', 'Day 6 is outside this 5-day plan.', 'an out-of-range item fails the whole save'
);
select throws_ok(
  $$select public.save_meal_plan_schedule(
    (select id from public.meal_plans where slug = 'nuede-lean'), 2, '{lunch}',
    '[{"day_number":1,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null},
      {"day_number":1,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000002","variant_id":null}]'::jsonb)$$,
  '23505', null, 'duplicate day/slot items fail the whole save'
);
select throws_ok(
  $$select public.save_meal_plan_schedule(
    (select id from public.meal_plans where slug = 'nuede-lean'), 2, '{lunch}',
    '[{"day_number":1,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000004","variant_id":"14200000-0000-4000-8000-000000000001"}]'::jsonb)$$,
  '23514', 'The chosen option does not belong to this meal.', 'an option from another meal fails the whole save'
);
select throws_ok(
  $$select public.save_meal_plan_schedule((select id from public.meal_plans where slug = 'nuede-lean'), 2, '{lunch}', '{"day_number":1}'::jsonb)$$,
  '22023', null, 'items must be an array'
);
select is(
  (select row(duration_days, included_slots, (select count(*)::integer from public.meal_plan_items i where i.meal_plan_id = p.id))::text
   from public.meal_plans p where slug = 'nuede-lean'),
  row(5, '{breakfast,lunch,dinner}'::text[], 0)::text,
  'failed saves leave the plan unchanged'
);

select lives_ok(
  $$select public.save_meal_plan_schedule(
    (select id from public.meal_plans where slug = 'nuede-lean'), 3, '{lunch,snack}',
    '[{"day_number":1,"meal_slot":"lunch","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null},
      {"day_number":2,"meal_slot":"snack","product_id":"14100000-0000-4000-8000-000000000003","variant_id":"14200000-0000-4000-8000-000000000001"}]'::jsonb)$$,
  'a hidden plan can save a partial draft schedule'
);
select is(
  (select row(duration_days, included_slots, (select count(*)::integer from public.meal_plan_items i where i.meal_plan_id = p.id))::text
   from public.meal_plans p where slug = 'nuede-lean'),
  row(3, '{lunch,snack}'::text[], 2)::text,
  'a successful save replaces length, slots and items together'
);
select is(
  (select count(*)::integer from public.admin_audit_log
   where action = 'meal_plan_schedule_replaced' and admin_user_id = '14900000-0000-4000-8000-000000000001'
     and entity_id = (select id from public.meal_plans where slug = 'nuede-lean')),
  1, 'a schedule save writes one trusted audit event'
);
select is(
  (select count(*)::integer from public.admin_audit_log
   where action = 'meal_plan_updated' and entity_id = (select id from public.meal_plans where slug = 'nuede-lean')),
  0, 'a schedule save does not also log a generic plan edit'
);

select throws_ok(
  $$select public.save_meal_plan_schedule('14300000-0000-4000-8000-000000000001', 2, '{breakfast}',
    '[{"day_number":1,"meal_slot":"breakfast","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null}]'::jsonb)$$,
  '23514', 'Fill every meal before publishing: 1 of 2 filled.', 'a published plan cannot be saved incomplete'
);
select is(
  (select count(*)::integer from public.meal_plan_items where meal_plan_id = '14300000-0000-4000-8000-000000000001'),
  4, 'the published schedule survives a refused save'
);
select lives_ok(
  $$select public.save_meal_plan_schedule('14300000-0000-4000-8000-000000000001', 1, '{breakfast}',
    '[{"day_number":1,"meal_slot":"breakfast","product_id":"14100000-0000-4000-8000-000000000001","variant_id":null}]'::jsonb)$$,
  'a published plan can be reshaped through one complete save'
);
select is(
  (select duration_days from public.meal_plans where id = '14300000-0000-4000-8000-000000000001'),
  1, 'the published plan has its new length'
);

-- ---------------------------------------------------------------------------
-- Admin writes and audit.
-- ---------------------------------------------------------------------------
select lives_ok(
  $$insert into public.meal_plans (id, slug, name) values ('14300000-0000-4000-8000-000000000002', 'mp-admin-plan', 'MP Admin Plan')$$,
  'an active admin can create a plan'
);
select lives_ok(
  $$update public.meal_plans set price_kobo = 3000000, name = 'MP Admin Plan Renamed' where id = '14300000-0000-4000-8000-000000000002'$$,
  'an active admin can edit a plan'
);
select throws_ok(
  $$update public.meal_plans set status = 'available' where id = '14300000-0000-4000-8000-000000000002'$$,
  '23514', 'Fill every meal before publishing: 0 of 15 filled.', 'admins cannot publish an empty plan'
);
select lives_ok(
  $$update public.meal_plans set status = 'sold_out' where id = '14300000-0000-4000-8000-000000000001'$$,
  'an admin can mark a complete plan sold out'
);
select results_eq(
  $$select action from public.admin_audit_log
    where entity_id in ('14300000-0000-4000-8000-000000000001', '14300000-0000-4000-8000-000000000002')
      and action in ('meal_plan_created', 'meal_plan_updated', 'meal_plan_price_changed', 'meal_plan_status_changed')
    order by action$$,
  $$values ('meal_plan_created'::text), ('meal_plan_price_changed'), ('meal_plan_status_changed'), ('meal_plan_updated')$$,
  'plan creation, edits, price and status changes are audited'
);
select lives_ok(
  $$update public.products set allergens = '{dairy,soy}' where id = '14100000-0000-4000-8000-000000000001'$$,
  'an active admin can change meal allergens'
);
select ok(
  exists (select 1 from public.admin_audit_log
    where action = 'product_updated' and entity_id = '14100000-0000-4000-8000-000000000001'
      and new_values -> 'allergens' = '["dairy","soy"]'::jsonb),
  'meal allergen changes are audited'
);
select lives_ok(
  $$delete from public.meal_plans where id = '14300000-0000-4000-8000-000000000002'$$,
  'an active admin can delete a hidden plan'
);

-- Storage: plan images may use meal-plans/<uuid>/.
select lives_ok(
  $$insert into storage.objects (bucket_id, name, metadata)
    values ('product-images', 'meal-plans/14300000-0000-4000-8000-000000000001/1a2b3c4d-0000-4000-8000-000000000001.webp', '{}'::jsonb)$$,
  'an active admin can upload a plan image under meal-plans/<uuid>/'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name, metadata)
    values ('product-images', 'meal-plan/14300000-0000-4000-8000-000000000001/1a2b3c4d-0000-4000-8000-000000000002.webp', '{}'::jsonb)$$,
  '42501', null, 'other prefixes are still rejected'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name, metadata)
    values ('product-images', 'meal-plans/not-a-uuid/1a2b3c4d-0000-4000-8000-000000000003.webp', '{}'::jsonb)$$,
  '42501', null, 'plan image folders must be UUIDs'
);
reset role;

-- ---------------------------------------------------------------------------
-- Guest and non-admin reads and writes.
-- ---------------------------------------------------------------------------
select ok(not has_column_privilege('anon', 'public.meal_plans', 'created_at', 'SELECT'), 'guests cannot read plan timestamps');
select ok(has_column_privilege('anon', 'public.meal_plans', 'price_kobo', 'SELECT'), 'guests can read plan prices');
select ok(not has_table_privilege('anon', 'public.meal_plans', 'INSERT'), 'guests have no plan insert grant');
select ok(not has_table_privilege('anon', 'public.meal_plan_items', 'DELETE'), 'guests have no item delete grant');

set local role anon;
select results_eq(
  $$select slug from public.meal_plans order by sort_order, slug$$,
  $$values ('mp-test-plan'::text)$$,
  'guests see only available or sold-out plans'
);
select is((select count(*)::integer from public.meal_plan_items), 1, 'guests see only items of visible plans');
select throws_ok($$select created_at from public.meal_plans$$, '42501', null, 'guests cannot read private plan columns');
select throws_ok($$insert into public.meal_plans (slug, name) values ('mp-guest', 'Guest')$$, '42501', null, 'guests cannot create plans');
select throws_ok($$update public.meal_plans set price_kobo = 1$$, '42501', null, 'guests cannot change plans');
select throws_ok($$delete from public.meal_plan_items$$, '42501', null, 'guests cannot remove plan meals');
select throws_ok(
  $$select public.save_meal_plan_schedule('14300000-0000-4000-8000-000000000001', 1, '{lunch}', '[]'::jsonb)$$,
  '42501', null, 'guests cannot call the schedule save'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name, metadata)
    values ('product-images', 'meal-plans/14300000-0000-4000-8000-000000000001/1a2b3c4d-0000-4000-8000-000000000004.webp', '{}'::jsonb)$$,
  '42501', null, 'guests cannot upload plan images'
);
reset role;

set local request.jwt.claims = '{"sub":"14900000-0000-4000-8000-000000000002","role":"authenticated"}';
set local role authenticated;
select is((select count(*)::integer from public.meal_plans), 1, 'a signed-in non-admin sees only visible plans');
select throws_ok($$insert into public.meal_plans (slug, name) values ('mp-non-admin', 'Nope')$$, '42501', null, 'a signed-in non-admin cannot create plans');
update public.meal_plans set name = 'Forged';
reset role;
select is((select count(*)::integer from public.meal_plans where name = 'Forged'), 0, 'a signed-in non-admin cannot change plans');

-- ---------------------------------------------------------------------------
-- Order persistence with the new columns.
-- ---------------------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$select public.create_order_atomic(
    '{
      "order_type":"meal_plan", "customer_name":"MP Order Customer", "customer_phone":"08000001400",
      "customer_email":null, "delivery_address":"14 Plan Street, Abuja", "delivery_landmark":null,
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001", "delivery_zone_name":"Central",
      "payment_method":"paystack", "subtotal_kobo":2500000, "delivery_fee_kobo":200000, "total_kobo":2700000,
      "total_calories":null, "total_protein_g":null, "total_carbohydrates_g":null, "total_fat_g":null,
      "nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02", "meal_plan_end_date":"2026-12-02",
      "meal_plan_id":"14300000-0000-4000-8000-000000000001", "meal_plan_name":"MP Test Plan",
      "customer_goal":"build_muscle", "customer_allergies":["dairy","egg"],
      "customer_allergies_other":"Kiwi", "allergy_acknowledged":true
    }'::jsonb,
    '[{"product_id":"14100000-0000-4000-8000-000000000001","variant_id":null,"product_name":"MP Dairy Bowl","variant_name":null,
       "unit_base_price_kobo":500000,"quantity":1,"line_total_kobo":500000,"calories":null,"protein_g":null,
       "carbohydrates_g":null,"fat_g":null,"scheduled_for":"2026-12-02","meal_slot":"breakfast","addons":[]}]'::jsonb
  )$$,
  'a one-day meal-plan order with allergy answers is stored'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP No Name","customer_phone":"08000001401","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02"}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', null, 'a new meal-plan order must name its plan'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP Bad Allergen","customer_phone":"08000001402","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP Test Plan",
      "customer_allergies":["milk"]}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', null, 'unknown customer allergens are rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP Scalar Allergen","customer_phone":"08000001403","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP Test Plan",
      "customer_allergies":"dairy"}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '22023', null, 'customer allergies must be an array'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP Bad Goal","customer_phone":"08000001404","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-02","meal_plan_name":"MP Test Plan",
      "customer_goal":"get_rich"}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', null, 'unknown customer goals are rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    '{"order_type":"meal_plan","customer_name":"MP Too Long","customer_phone":"08000001405","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":"2026-12-02","meal_plan_end_date":"2026-12-16","meal_plan_name":"MP Test Plan"}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100,"scheduled_for":"2026-12-02","meal_slot":"lunch"}]'::jsonb
  )$$,
  '23514', null, 'meal-plan orders longer than 14 days are rejected'
);
select throws_ok(
  $$select public.create_order_atomic(
    ('{"order_type":"cart","customer_name":"MP Long Other","customer_phone":"08000001406","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "customer_allergies_other":"' || repeat('x', 301) || '"}')::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100}]'::jsonb
  )$$,
  '23514', null, '"Other allergies" text is at most 300 characters'
);
select lives_ok(
  $$select public.create_order_atomic(
    '{"order_type":"cart","customer_name":"MP Cart Defaults","customer_phone":"08000001407","delivery_address":"14 Plan Street, Abuja",
      "delivery_zone_id":"50000000-0000-4000-8000-000000000001","delivery_zone_name":"Central","payment_method":"paystack",
      "subtotal_kobo":100,"delivery_fee_kobo":0,"total_kobo":100,"nutrition_completeness":"unavailable",
      "meal_plan_start_date":null,"meal_plan_end_date":null}'::jsonb,
    '[{"product_name":"Meal","unit_base_price_kobo":100,"quantity":1,"line_total_kobo":100}]'::jsonb
  )$$,
  'existing cart callers that send no answers still work'
);
reset role;

select results_eq(
  $$select meal_plan_id, meal_plan_name, customer_goal, customer_allergies, customer_allergies_other, allergy_acknowledged,
           meal_plan_start_date, meal_plan_end_date, payment_status
    from public.orders where customer_name = 'MP Order Customer'$$,
  $$values ('14300000-0000-4000-8000-000000000001'::uuid, 'MP Test Plan'::text, 'build_muscle'::text, '{dairy,egg}'::text[], 'Kiwi'::text, true,
            '2026-12-02'::date, '2026-12-02'::date, 'unpaid'::text)$$,
  'create_order_atomic stores the plan, goal, allergies and acknowledgement'
);
select results_eq(
  $$select meal_plan_id, meal_plan_name, customer_goal, customer_allergies, customer_allergies_other, allergy_acknowledged
    from public.orders where customer_name = 'MP Cart Defaults'$$,
  $$values (null::uuid, null::text, null::text, '{}'::text[], null::text, false)$$,
  'cart orders default to no plan and no declared allergies'
);

select * from finish();

rollback;
