-- Payment review hardening (26 November 2026).
--   Gap 1: Paystack "abandoned" means the customer has not finished paying yet,
--          so it now stays pending instead of failing the order.
--   Gap 2: Paystack refunds are recorded; a full refund marks the order
--          refunded, and analytics revenue subtracts every refunded kobo.
--   Gap 3: orders with money attached (paid, refunded, or a Paystack attempt
--          still in progress) can no longer be deleted.
--   Gap 6: a small fixed-window rate limiter for the public checkout endpoints.

-- ---------------------------------------------------------------------------
-- Gap 6: per-visitor request budgets. Subjects are SHA-256 hashes of IP
-- addresses computed by the Edge Function; raw addresses are never stored.
-- ---------------------------------------------------------------------------
create table private.request_rate_limits (
  bucket text not null,
  subject_hash text not null,
  window_start timestamptz not null,
  request_count integer not null,
  primary key (bucket, subject_hash, window_start),
  constraint request_rate_limits_count_positive check (request_count > 0)
);

revoke all privileges on table private.request_rate_limits from public, anon, authenticated;

create or replace function public.consume_rate_limit(
  p_bucket text,
  p_subject_hash text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_window timestamptz;
  used integer;
begin
  if p_bucket is null or p_bucket !~ '^[a-z_]{1,40}$'
    or p_subject_hash is null or p_subject_hash !~ '^[0-9a-f]{64}$'
    or p_limit is null or p_limit < 1
    or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception using errcode = '22023', message = 'Invalid rate-limit request.';
  end if;

  current_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into private.request_rate_limits as counter (bucket, subject_hash, window_start, request_count)
  values (p_bucket, p_subject_hash, current_window, 1)
  on conflict (bucket, subject_hash, window_start)
  do update set request_count = counter.request_count + 1
  returning counter.request_count into used;

  -- Occasional housekeeping keeps the table small without a scheduled job.
  if random() < 0.01 then
    delete from private.request_rate_limits where window_start < now() - interval '1 day';
  end if;

  return used <= p_limit;
end;
$$;

alter function public.consume_rate_limit(text, text, integer, integer) owner to postgres;
revoke all on function public.consume_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, text, integer, integer) to service_role;

comment on function public.consume_rate_limit(text, text, integer, integer) is
  'Counts one request for a hashed visitor in a fixed window and returns whether it is within the limit; backend service role only.';

-- ---------------------------------------------------------------------------
-- Gap 2: refund storage. payments.refunded_kobo is the running total of
-- processed refunds; payment_refunds keeps one row per processed refund so a
-- repeated webhook can never be counted twice.
-- ---------------------------------------------------------------------------
alter table public.payments
  add column refunded_kobo bigint not null default 0,
  add constraint payments_refunded_within_amount
    check (refunded_kobo >= 0 and refunded_kobo <= amount_kobo);

create table public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete restrict,
  provider text not null default 'paystack',
  provider_refund_key text not null,
  amount_kobo bigint not null,
  currency text not null,
  processed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint payment_refunds_provider_allowed check (provider = 'paystack'),
  constraint payment_refunds_key_not_blank check (btrim(provider_refund_key) <> ''),
  constraint payment_refunds_amount_positive check (amount_kobo > 0),
  constraint payment_refunds_currency_ngn check (currency = 'NGN'),
  constraint payment_refunds_key_unique unique (provider, provider_refund_key)
);

create index payment_refunds_payment_idx on public.payment_refunds (payment_id);

alter table public.payment_refunds enable row level security;
revoke all privileges on table public.payment_refunds from public, anon, authenticated;
grant all privileges on table public.payment_refunds to service_role;
grant select on table public.payment_refunds to authenticated;

create policy payment_refunds_active_admin_select on public.payment_refunds
for select to authenticated using ((select private.is_active_admin()));

-- ---------------------------------------------------------------------------
-- Gaps 1 and 2: reconciliation. Changes from 20260903000300:
--   * "abandoned" is pending, not failed (the hosted checkout can still be paid);
--   * a refunded payment is terminal like a verified one, so a replayed
--     charge.success can never turn a refunded order back into a paid one.
-- ---------------------------------------------------------------------------
create or replace function public.reconcile_paystack_payment_atomic(
  p_provider_reference text,
  p_provider_status text,
  p_provider_amount_kobo bigint,
  p_provider_currency text,
  p_provider_transaction_id text,
  p_occurred_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment_record public.payments%rowtype;
  normalized_status text := lower(coalesce(p_provider_status, ''));
  normalized_currency text := upper(coalesce(p_provider_currency, ''));
  transaction_id numeric(20, 0);
  outcome text;
begin
  if p_provider_transaction_id is not null and p_provider_transaction_id <> '' then
    if p_provider_transaction_id !~ '^[0-9]{1,20}$' then
      raise exception using errcode = '22023', message = 'Invalid provider transaction identifier.';
    end if;
    transaction_id := p_provider_transaction_id::numeric(20, 0);
  end if;

  select * into payment_record
  from public.payments
  where provider = 'paystack' and provider_reference = p_provider_reference
  for update;

  if not found then
    return null;
  end if;

  perform 1 from public.orders where id = payment_record.order_id for update;

  -- Verified payments and refunded payments are terminal. Paystack retries
  -- webhooks until acknowledged, so duplicates must be harmless no-ops.
  if (payment_record.status = 'paid' and payment_record.verification_status = 'verified')
    or payment_record.status = 'refunded' then
    return jsonb_build_object(
      'payment_id', payment_record.id,
      'order_id', payment_record.order_id,
      'status', payment_record.status,
      'verification_status', payment_record.verification_status,
      'idempotent', true
    );
  end if;

  -- Provider success is insufficient on its own: amount and NGN currency must
  -- match the server-created attempt before the order can become paid.
  if p_provider_amount_kobo is distinct from payment_record.amount_kobo then
    outcome := 'amount_mismatch';
  elsif normalized_currency <> 'NGN' then
    outcome := 'currency_mismatch';
  elsif normalized_status = 'success' then
    outcome := 'paid';
  elsif normalized_status in ('failed', 'reversed') then
    outcome := 'failed';
  else
    -- Includes "abandoned", "ongoing", "pending", "processing" and "queued":
    -- none is final, so the attempt stays open for a later success.
    outcome := 'pending';
  end if;

  update public.payments
  set provider_transaction_id = coalesce(transaction_id, provider_transaction_id),
      provider_status = nullif(normalized_status, ''),
      provider_amount_kobo = p_provider_amount_kobo,
      provider_currency = nullif(normalized_currency, ''),
      last_event_at = coalesce(p_occurred_at, now()),
      status = case outcome when 'paid' then 'paid' when 'pending' then 'pending' else 'failed' end,
      verification_status = case outcome when 'paid' then 'verified' when 'pending' then 'unverified' else 'failed' end,
      failure_code = case when outcome in ('amount_mismatch', 'currency_mismatch') then outcome when outcome = 'failed' then 'provider_failed' else null end,
      verified_at = case when outcome = 'paid' then coalesce(verified_at, now()) else null end
  where id = payment_record.id;

  -- Payment reconciliation deliberately never changes fulfilment_status; payment
  -- confirmation and operational delivery progress are separate state machines.
  update public.orders
  set payment_status = case outcome when 'paid' then 'paid' when 'pending' then 'pending' else 'failed' end
  where id = payment_record.order_id and payment_status not in ('paid', 'refunded');

  return jsonb_build_object(
    'payment_id', payment_record.id,
    'order_id', payment_record.order_id,
    'status', case outcome when 'amount_mismatch' then 'failed' when 'currency_mismatch' then 'failed' else outcome end,
    'verification_status', case outcome when 'paid' then 'verified' when 'pending' then 'unverified' else 'failed' end,
    'failure_code', case when outcome in ('amount_mismatch', 'currency_mismatch') then outcome when outcome = 'failed' then 'provider_failed' else null end,
    'idempotent', false
  );
end;
$$;

alter function public.reconcile_paystack_payment_atomic(text, text, bigint, text, text, timestamptz) owner to postgres;
revoke all on function public.reconcile_paystack_payment_atomic(text, text, bigint, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.reconcile_paystack_payment_atomic(text, text, bigint, text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Gap 2: apply one processed Paystack refund (from a signed refund.processed
-- webhook). Partial refunds add to refunded_kobo; once everything paid has been
-- refunded, the payment and order become "refunded". Fulfilment is untouched.
-- ---------------------------------------------------------------------------
create or replace function public.record_paystack_refund_atomic(
  p_provider_reference text,
  p_refund_key text,
  p_amount_kobo bigint,
  p_currency text,
  p_processed_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment_record public.payments%rowtype;
  inserted_id uuid;
  new_refunded bigint;
  fully_refunded boolean;
begin
  if p_refund_key is null or btrim(p_refund_key) = '' or length(p_refund_key) > 200 then
    raise exception using errcode = '22023', message = 'Invalid refund key.';
  end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception using errcode = '22023', message = 'Invalid refund amount.';
  end if;

  select * into payment_record
  from public.payments
  where provider = 'paystack' and provider_reference = p_provider_reference
  for update;

  if not found then
    return null;
  end if;

  perform 1 from public.orders where id = payment_record.order_id for update;

  -- Only money that was verifiably received can be refunded.
  if payment_record.status not in ('paid', 'refunded') or payment_record.verification_status <> 'verified' then
    return jsonb_build_object('payment_id', payment_record.id, 'applied', false, 'reason', 'payment_not_paid');
  end if;
  if upper(coalesce(p_currency, '')) <> 'NGN' then
    return jsonb_build_object('payment_id', payment_record.id, 'applied', false, 'reason', 'currency_mismatch');
  end if;

  insert into public.payment_refunds (payment_id, provider_refund_key, amount_kobo, currency, processed_at)
  values (payment_record.id, p_refund_key, p_amount_kobo, 'NGN', coalesce(p_processed_at, now()))
  on conflict (provider, provider_refund_key) do nothing
  returning id into inserted_id;

  if inserted_id is null then
    return jsonb_build_object(
      'payment_id', payment_record.id,
      'applied', false,
      'reason', 'duplicate',
      'refunded_kobo', payment_record.refunded_kobo,
      'status', payment_record.status
    );
  end if;

  -- Paystack never refunds more than was paid; the cap is a safety net so a
  -- malformed event cannot break the payments_refunded_within_amount check.
  new_refunded := least(payment_record.refunded_kobo + p_amount_kobo, payment_record.amount_kobo);
  fully_refunded := new_refunded >= payment_record.amount_kobo;

  update public.payments
  set refunded_kobo = new_refunded,
      status = case when fully_refunded then 'refunded' else status end,
      last_event_at = coalesce(p_processed_at, now())
  where id = payment_record.id;

  if fully_refunded then
    update public.orders
    set payment_status = 'refunded'
    where id = payment_record.order_id;
  end if;

  return jsonb_build_object(
    'payment_id', payment_record.id,
    'order_id', payment_record.order_id,
    'applied', true,
    'refunded_kobo', new_refunded,
    'status', case when fully_refunded then 'refunded' else payment_record.status end
  );
end;
$$;

alter function public.record_paystack_refund_atomic(text, text, bigint, text, timestamptz) owner to postgres;
revoke all on function public.record_paystack_refund_atomic(text, text, bigint, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_paystack_refund_atomic(text, text, bigint, text, timestamptz) to service_role;

comment on function public.record_paystack_refund_atomic(text, text, bigint, text, timestamptz) is
  'Idempotently records one processed Paystack refund against a verified payment; a full refund marks the payment and order refunded. Backend service role only.';

-- ---------------------------------------------------------------------------
-- Gap 2: analytics revenue is net of refunds. Same columns and evidence rules
-- as 20260906000200; only revenue_kobo now subtracts refunded kobo. Fully
-- refunded orders were already excluded by payment_status = 'paid'.
-- ---------------------------------------------------------------------------
create or replace view private.analytics_eligible_sales as
select
  order_row.id as order_id,
  order_row.order_reference,
  order_row.order_type,
  order_row.payment_method,
  order_row.delivery_zone_id,
  order_row.delivery_zone_name,
  order_row.subtotal_kobo,
  order_row.delivery_fee_kobo,
  (order_row.total_kobo - refunds.refunded_kobo)::bigint as revenue_kobo,
  trusted_payment.paid_at,
  (trusted_payment.paid_at at time zone 'Africa/Lagos')::date as sale_date
from public.orders as order_row
cross join lateral (
  select min(evidence.paid_at) as paid_at
  from (
    select payment.verified_at as paid_at
    from public.payments as payment
    where order_row.payment_method = 'paystack'
      and payment.order_id = order_row.id
      and payment.payment_method = 'paystack'
      and payment.provider = 'paystack'
      and payment.status = 'paid'
      and payment.verification_status = 'verified'
      and payment.verified_at is not null
      and payment.amount_kobo = order_row.total_kobo
      and payment.provider_amount_kobo = order_row.total_kobo
      and upper(payment.provider_currency) = 'NGN'

    union all

    select payment.created_at as paid_at
    from public.payments as payment
    where order_row.payment_method = 'whatsapp'
      and payment.order_id = order_row.id
      and payment.payment_method = 'whatsapp'
      and payment.provider is null
      and payment.status = 'paid'
      and payment.verification_status = 'not_applicable'
      and payment.amount_kobo = order_row.total_kobo
      and exists (
        select 1
        from public.admin_audit_log as audit
        where audit.action = 'whatsapp_order_marked_paid'
          and audit.entity_type = 'order'
          and audit.entity_id = order_row.id
          and audit.new_values ->> 'payment_id' = payment.id::text
      )
  ) as evidence
) as trusted_payment
cross join lateral (
  select coalesce(sum(payment.refunded_kobo), 0)::bigint as refunded_kobo
  from public.payments as payment
  where payment.order_id = order_row.id
) as refunds
where order_row.payment_status = 'paid'
  and order_row.payment_method in ('paystack', 'whatsapp')
  and trusted_payment.paid_at is not null;

comment on view private.analytics_eligible_sales is
  'Canonical one-row-per-order sales evidence: verified matching Paystack payments or audited WhatsApp confirmations. revenue_kobo is net of processed refunds.';

-- ---------------------------------------------------------------------------
-- Gap 3: owner deletion is limited to orders with no money attached.
-- Same as 20260906000100 plus the two guards after the confirmation check.
-- ---------------------------------------------------------------------------
create or replace function public.delete_admin_order(p_order_id uuid, p_confirmation text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
  order_record public.orders%rowtype;
  deleted_item_count integer;
  deleted_payment_count integer;
begin
  select admin_user.email
  into actor_email
  from public.admin_users as admin_user
  where admin_user.id = actor_id
    and admin_user.is_active
    and admin_user.role = 'owner';

  if actor_email is null then
    raise exception using errcode = '42501', message = 'OWNER_ACCESS_REQUIRED';
  end if;

  select * into order_record
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'ORDER_NOT_FOUND';
  end if;

  if btrim(coalesce(p_confirmation, '')) <> order_record.order_reference then
    raise exception using errcode = '22023', message = 'ORDER_DELETE_CONFIRMATION_MISMATCH';
  end if;

  -- Money was received (or returned): the record is financial history and must
  -- stay. Cancel the order's fulfilment instead.
  if order_record.payment_status in ('paid', 'refunded')
    or exists (
      select 1 from public.payments as payment
      where payment.order_id = order_record.id
        and (payment.status in ('paid', 'refunded')
          or payment.verification_status = 'verified'
          or payment.refunded_kobo > 0)
    ) then
    raise exception using errcode = 'P0001', message = 'PAID_ORDER_DELETE_FORBIDDEN';
  end if;

  -- A recent Paystack attempt may still be completed by the customer; deleting
  -- it would leave a successful charge with no order to attach to.
  if exists (
    select 1 from public.payments as payment
    where payment.order_id = order_record.id
      and payment.provider = 'paystack'
      and payment.status = 'pending'
      and payment.created_at > now() - interval '24 hours'
  ) then
    raise exception using errcode = 'P0001', message = 'PAYMENT_IN_PROGRESS_DELETE_FORBIDDEN';
  end if;

  select count(*)::integer into deleted_item_count
  from public.order_items
  where order_id = order_record.id;

  select count(*)::integer into deleted_payment_count
  from public.payments
  where order_id = order_record.id;

  insert into public.admin_audit_log (
    admin_user_id,
    admin_email_snapshot,
    action,
    entity_type,
    entity_id,
    previous_values,
    new_values
  ) values (
    actor_id,
    actor_email,
    'order_deleted',
    'order',
    order_record.id,
    jsonb_build_object(
      'order_reference', order_record.order_reference,
      'payment_status', order_record.payment_status,
      'fulfilment_status', order_record.fulfilment_status,
      'total_kobo', order_record.total_kobo,
      'order_item_count', deleted_item_count,
      'payment_count', deleted_payment_count
    ),
    jsonb_build_object('deleted', true)
  );

  delete from public.order_item_addons as addon
  using public.order_items as item
  where addon.order_item_id = item.id
    and item.order_id = order_record.id;

  delete from public.payments
  where order_id = order_record.id;

  delete from public.order_items
  where order_id = order_record.id;

  delete from public.orders
  where id = order_record.id;

  return jsonb_build_object(
    'id', order_record.id,
    'order_reference', order_record.order_reference,
    'deleted', true,
    'deleted_order_items', deleted_item_count,
    'deleted_payments', deleted_payment_count
  );
end;
$$;

alter function public.delete_admin_order(uuid, text) owner to postgres;
revoke all on function public.delete_admin_order(uuid, text) from public, anon, authenticated;
grant execute on function public.delete_admin_order(uuid, text) to authenticated;

comment on function public.delete_admin_order(uuid, text) is
  'Permanently deletes one order graph for an active owner after exact reference confirmation, only when no money is attached (never paid or refunded, no Paystack attempt from the last 24 hours), keeping a minimal audit event.';
