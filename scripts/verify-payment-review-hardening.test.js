// Payment review hardening (26 November 2026): gaps 1, 2, 3, 5 and 6.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { addCartItem, incrementCartItem, MAX_CART_LINES, MAX_LINE_QUANTITY, normalizeCartItems, setCartItemQuantity } from "../packages/domain/src/cart.js";
import { checkoutSubmissionSchema } from "../packages/validation/src/checkout.js";
import { MAX_ORDER_TOTAL_KOBO } from "../packages/validation/src/orderLimits.js";
import { paymentResultState } from "../apps/storefront/src/features/checkout/utils/paymentResultModel.js";
import { buildOrderSnapshot } from "../supabase/functions/_shared/order/snapshots.js";
import { clientAddress, consumeRateLimit, hashSubject, RATE_LIMITS } from "../supabase/functions/_shared/rateLimit.js";
import { normalizePaymentResult } from "../supabase/functions/_shared/paystack/persistence.js";
import { signPaystackPayload } from "../supabase/functions/_shared/paystack/signature.js";
import { handleCreateWhatsappOrderRequest } from "../supabase/functions/create-whatsapp-order/handler.js";
import { handleInitializePaystackRequest } from "../supabase/functions/initialize-paystack/handler.js";
import { processPaystackWebhook, refundKey } from "../supabase/functions/paystack-webhook/handler.js";
import { handleVerifyPaystackPaymentRequest, verifyKnownPaystackPayment } from "../supabase/functions/verify-paystack-payment/handler.js";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const MIGRATION = "supabase/migrations/20261126000100_harden_payment_integrity.sql";
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const productId = uuid(9001);
const zoneId = uuid(9002);
const logger = { error() {} };

function cartContract(items) {
  return {
    orderType: "cart",
    customer: { fullName: "Ada Obi", phone: "08030000000", email: "ada@example.com", address: "12 Test Street, Lagos", landmark: "" },
    deliveryZoneId: zoneId,
    paymentMethod: "paystack",
    items,
  };
}

// ---------------------------------------------------------------------------
// Gap 6: order size caps.
// ---------------------------------------------------------------------------
test("gap 6: checkout rejects oversized quantities and baskets", () => {
  const line = (quantity) => ({ productId, variantId: null, addonIds: [], quantity });
  assert.equal(checkoutSubmissionSchema.safeParse(cartContract([line(MAX_LINE_QUANTITY)])).success, true);
  assert.equal(checkoutSubmissionSchema.safeParse(cartContract([line(MAX_LINE_QUANTITY + 1)])).success, false);
  assert.equal(checkoutSubmissionSchema.safeParse(cartContract([line(2_147_483_647)])).success, false);
  const lines = Array.from({ length: MAX_CART_LINES + 1 }, (_, index) => ({ productId: uuid(index + 1), variantId: null, addonIds: [], quantity: 1 }));
  assert.equal(checkoutSubmissionSchema.safeParse(cartContract(lines.slice(0, MAX_CART_LINES))).success, true);
  assert.equal(checkoutSubmissionSchema.safeParse(cartContract(lines)).success, false);
});

test("gap 6: the cart clamps quantities and stops adding lines at the limits", () => {
  const config = { productId, variantId: null, addonIds: [], quantity: 40 };
  let items = addCartItem([], config);
  items = addCartItem(items, { ...config, quantity: 40 });
  assert.equal(items[0].quantity, MAX_LINE_QUANTITY);
  const key = JSON.stringify([productId, null, []]);
  assert.equal(incrementCartItem(items, key)[0].quantity, MAX_LINE_QUANTITY);
  assert.equal(setCartItemQuantity(items, key, 9999)[0].quantity, MAX_LINE_QUANTITY);
  assert.equal(normalizeCartItems([{ ...config, quantity: 500 }])[0].quantity, MAX_LINE_QUANTITY);
  const many = Array.from({ length: MAX_CART_LINES + 5 }, (_, index) => ({ productId: uuid(index + 1), variantId: null, addonIds: [], quantity: 1 }));
  assert.equal(normalizeCartItems(many).length, MAX_CART_LINES);
});

test("gap 6: the server refuses an order total above the online limit", () => {
  const validated = {
    deliveryZone: { id: zoneId, name: "Central", feeKobo: 0 },
    items: [{
      configuration: { productId, variantId: null, addonIds: [], quantity: 2 },
      product: { id: productId, name: "Feast", calories: null, protein_g: null, carbohydrates_g: null, fat_g: null },
      variant: null,
      addons: [],
      basePriceKobo: MAX_ORDER_TOTAL_KOBO / 2 + 1,
      scheduledFor: null,
      mealSlot: null,
    }],
  };
  const request = { orderType: "cart", paymentMethod: "paystack", customer: cartContract([]).customer };
  assert.throws(() => buildOrderSnapshot(request, validated), { code: "ORDER_TOTAL_TOO_LARGE", status: 422 });
  validated.items[0].basePriceKobo = MAX_ORDER_TOTAL_KOBO / 2;
  assert.equal(buildOrderSnapshot(request, validated).order.total_kobo, MAX_ORDER_TOTAL_KOBO);
});

// ---------------------------------------------------------------------------
// Gap 6: rate limiting.
// ---------------------------------------------------------------------------
test("gap 6: client address prefers proxy headers and hashes are stable hex", async () => {
  const request = (headers) => new Request("https://test.invalid", { method: "POST", headers });
  assert.equal(clientAddress(request({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" })), "1.2.3.4");
  assert.equal(clientAddress(request({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
  assert.equal(clientAddress(request({})), null);
  const hash = await hashSubject("1.2.3.4");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, await hashSubject("1.2.3.4"));
  assert.notEqual(hash, await hashSubject("1.2.3.5"));
});

test("gap 6: the limiter fails open without an address or when the database errors", async () => {
  const withIp = new Request("https://test.invalid", { method: "POST", headers: { "x-real-ip": "1.2.3.4" } });
  const noIp = new Request("https://test.invalid", { method: "POST" });
  let calls = 0;
  const client = { rpc: async () => { calls += 1; return { data: false, error: null }; } };
  assert.equal(await consumeRateLimit(client, noIp, RATE_LIMITS.checkout, { logger }), true);
  assert.equal(calls, 0);
  assert.equal(await consumeRateLimit(client, withIp, RATE_LIMITS.checkout, { logger }), false);
  const broken = { rpc: async () => ({ data: null, error: { message: "boom" } }) };
  assert.equal(await consumeRateLimit(broken, withIp, RATE_LIMITS.checkout, { logger }), true);
});

test("gap 6: public handlers answer 429 before any order or payment work", async () => {
  const blocked = async () => false;
  const request = () => new Request("https://test.invalid", { method: "POST", body: "{}" });
  let work = 0;
  const responses = [
    await handleCreateWhatsappOrderRequest(request(), { logger, rateLimit: blocked, createOrder: () => { work += 1; } }),
    await handleInitializePaystackRequest(request(), { logger, rateLimit: blocked, createCheckout: () => { work += 1; } }),
    await handleVerifyPaystackPaymentRequest(request(), { logger, rateLimit: blocked, verifyPayment: () => { work += 1; } }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, "RATE_LIMITED");
    assert.ok(Number(response.headers.get("retry-after")) > 0);
  }
  assert.equal(work, 0);
  assert.equal(paymentResultState({ reference: "NUE-abcdef123", isPending: false, isError: true, errorCode: "RATE_LIMITED" }), "pending");
});

// ---------------------------------------------------------------------------
// Gap 1: failed is not final.
// ---------------------------------------------------------------------------
function paymentRow(status, orderStatus, verification = "unverified") {
  return {
    amount_kobo: 500000,
    status,
    verification_status: verification,
    provider_reference: "NUE-abc123456",
    orders: { order_reference: "NUE-000001", payment_status: orderStatus, fulfilment_status: "pending", total_kobo: 500000 },
  };
}

test("gap 1: a locally failed attempt is re-checked with Paystack and can become paid", async () => {
  let row = paymentRow("failed", "failed", "failed");
  let providerCalls = 0;
  const result = await verifyKnownPaystackPayment("NUE-abc123456", null, {
    loadPayment: async () => row,
    verifyTransaction: async () => { providerCalls += 1; return { reference: "NUE-abc123456", status: "success", amount: 500000, currency: "NGN" }; },
    reconcile: async () => { row = paymentRow("paid", "paid", "verified"); },
  });
  assert.equal(providerCalls, 1);
  assert.equal(result.status, "paid");
});

test("gap 1/2: paid and refunded attempts are final and need no provider call", async () => {
  for (const [row, expected] of [[paymentRow("paid", "paid", "verified"), "paid"], [paymentRow("refunded", "refunded", "verified"), "refunded"]]) {
    const result = await verifyKnownPaystackPayment("NUE-abc123456", null, {
      loadPayment: async () => row,
      verifyTransaction: async () => { throw new Error("must not be called"); },
    });
    assert.equal(result.status, expected);
  }
  assert.equal(normalizePaymentResult(paymentRow("paid", "refunded", "verified")).status, "refunded");
  assert.equal(paymentResultState({ reference: "NUE-abcdef123", isPending: false, isError: false, payment: { status: "refunded" } }), "refunded");
});

// ---------------------------------------------------------------------------
// Gap 2: refund webhooks.
// ---------------------------------------------------------------------------
const SECRET = "sk_test_payment_review";

async function sendWebhook(body, dependencies) {
  const raw = JSON.stringify(body);
  return processPaystackWebhook(raw, await signPaystackPayload(raw, SECRET), null, { secretKey: SECRET, ...dependencies });
}

test("gap 2: refund.processed is recorded with a string kobo amount and a stable key", async () => {
  const recorded = [];
  const result = await sendWebhook({
    event: "refund.processed",
    data: { status: "processed", transaction_reference: "NUE-abc123456", refund_reference: "132013318360", amount: "5000", currency: "NGN" },
  }, { recordRefund: async (_client, refund) => { recorded.push(refund); return { applied: true }; } });
  assert.deepEqual(result, { received: true, matched: true, refund: true, applied: true });
  assert.deepEqual(recorded, [{ transactionReference: "NUE-abc123456", refundKey: "ref:132013318360", amountKobo: 5000, currency: "NGN" }]);
  assert.equal(refundKey({ refund_reference: null, id: 77, transaction_reference: "NUE-x", amount: 10 }), "id:77");
  assert.equal(refundKey({ refund_reference: null, transaction_reference: "NUE-x", amount: 10 }), "txn:NUE-x:10");
});

test("gap 2: other refund events change nothing and unsigned refunds are rejected", async () => {
  let calls = 0;
  const recordRefund = async () => { calls += 1; };
  for (const event of ["refund.pending", "refund.processing", "refund.failed", "refund.needs-attention"]) {
    const result = await sendWebhook({ event, data: { status: event.split(".")[1], transaction_reference: "NUE-abc123456", amount: "5000", currency: "NGN" } }, { recordRefund });
    assert.equal(result.ignored, true);
  }
  await assert.rejects(
    processPaystackWebhook(JSON.stringify({ event: "refund.processed", data: {} }), "0".repeat(128), null, { secretKey: SECRET, recordRefund }),
    { code: "INVALID_WEBHOOK_SIGNATURE" },
  );
  await assert.rejects(
    sendWebhook({ event: "refund.processed", data: { status: "pending", transaction_reference: "NUE-abc123456", amount: "5000", currency: "NGN" } }, { recordRefund }),
    { code: "INVALID_WEBHOOK" },
  );
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------------------
// Database behaviour for gaps 1, 2, 3 and 6 against an isolated PGlite.
// ---------------------------------------------------------------------------
async function databaseWithMigration() {
  const db = new PGlite();
  await db.exec(`
    create schema auth;
    create schema private;
    create role anon;
    create role authenticated;
    create role service_role;
    create function auth.uid() returns uuid language sql stable as $$ select '${uuid(1)}'::uuid $$;
    create function private.is_active_admin() returns boolean language sql stable as $$ select true $$;
    create table public.admin_users (id uuid primary key, email text, is_active boolean, role text);
    create table public.orders (
      id uuid primary key, order_reference text, order_type text default 'cart', payment_method text,
      payment_status text, fulfilment_status text default 'pending', delivery_zone_id uuid,
      delivery_zone_name text default 'Central', subtotal_kobo bigint, delivery_fee_kobo bigint default 0,
      total_kobo bigint
    );
    create table public.order_items (id uuid primary key default gen_random_uuid(), order_id uuid);
    create table public.order_item_addons (id uuid primary key default gen_random_uuid(), order_item_id uuid);
    create table public.payments (
      id uuid primary key default gen_random_uuid(), order_id uuid, payment_method text, provider text,
      amount_kobo bigint not null, status text, provider_reference text, verification_status text,
      verified_at timestamptz, provider_transaction_id numeric(20, 0), provider_status text,
      provider_amount_kobo bigint, provider_currency text, failure_code text, last_event_at timestamptz,
      created_at timestamptz default now()
    );
    create table public.admin_audit_log (
      id uuid primary key default gen_random_uuid(), admin_user_id uuid, admin_email_snapshot text,
      action text, entity_type text, entity_id uuid, previous_values jsonb, new_values jsonb,
      created_at timestamptz default now()
    );
    insert into public.admin_users values ('${uuid(1)}', 'owner@nuede.test', true, 'owner');
  `);
  await db.exec(await read(MIGRATION));
  return db;
}

async function addPaystackOrder(db, n, { orderStatus = "pending", paymentStatus = "pending", verification = "unverified", createdAt = "now()" } = {}) {
  await db.exec(`
    insert into public.orders (id, order_reference, payment_method, payment_status, subtotal_kobo, total_kobo)
    values ('${uuid(n)}', 'NUE-${n}', 'paystack', '${orderStatus}', 500000, 500000);
    insert into public.payments (order_id, payment_method, provider, amount_kobo, status, provider_reference, verification_status, verified_at, created_at)
    values ('${uuid(n)}', 'paystack', 'paystack', 500000, '${paymentStatus}', 'NUE-ref-${n}', '${verification}',
      ${verification === "verified" ? "now()" : "null"}, ${createdAt});
  `);
}

const reconcile = (db, n, status, amount = 500000) => db.query(
  `select public.reconcile_paystack_payment_atomic('NUE-ref-${n}', '${status}', ${amount}, 'NGN', null) as result`,
);
const orderStatus = async (db, n) => (await db.query(`select payment_status from public.orders where id = '${uuid(n)}'`)).rows[0].payment_status;

test("gap 1 (SQL): abandoned stays pending and a later success still pays the order", async () => {
  const db = await databaseWithMigration();
  try {
    await addPaystackOrder(db, 10);
    await reconcile(db, 10, "abandoned");
    assert.equal(await orderStatus(db, 10), "pending");
    await reconcile(db, 10, "failed");
    assert.equal(await orderStatus(db, 10), "failed");
    await reconcile(db, 10, "success");
    assert.equal(await orderStatus(db, 10), "paid");
    assert.equal((await reconcile(db, 10, "failed")).rows[0].result.idempotent, true);
    assert.equal(await orderStatus(db, 10), "paid");

    await addPaystackOrder(db, 11);
    await reconcile(db, 11, "success", 499999);
    assert.equal(await orderStatus(db, 11), "failed");
  } finally {
    await db.close();
  }
});

test("gap 2 (SQL): refunds are idempotent, partial refunds net revenue, full refunds are terminal", async () => {
  const db = await databaseWithMigration();
  const refund = (n, key, amount) => db.query(`select public.record_paystack_refund_atomic('NUE-ref-${n}', '${key}', ${amount}, 'NGN') as result`);
  try {
    await addPaystackOrder(db, 20);
    await reconcile(db, 20, "success");
    await db.exec(`update public.payments set provider_amount_kobo = 500000, provider_currency = 'NGN' where provider_reference = 'NUE-ref-20'`);

    assert.equal((await refund(20, "ref:A", 100000)).rows[0].result.applied, true);
    assert.equal((await refund(20, "ref:A", 100000)).rows[0].result.reason, "duplicate");
    const partial = (await db.query(`select status, refunded_kobo from public.payments where provider_reference = 'NUE-ref-20'`)).rows[0];
    assert.equal(partial.status, "paid");
    assert.equal(Number(partial.refunded_kobo), 100000);
    assert.equal(await orderStatus(db, 20), "paid");
    const sale = (await db.query(`select revenue_kobo from private.analytics_eligible_sales where order_id = '${uuid(20)}'`)).rows[0];
    assert.equal(Number(sale.revenue_kobo), 400000);

    assert.equal((await refund(20, "ref:B", 400000)).rows[0].result.status, "refunded");
    assert.equal(await orderStatus(db, 20), "refunded");
    assert.equal((await db.query(`select count(*)::integer as count from private.analytics_eligible_sales where order_id = '${uuid(20)}'`)).rows[0].count, 0);

    // A replayed charge.success must not resurrect a refunded order.
    assert.equal((await reconcile(db, 20, "success")).rows[0].result.idempotent, true);
    assert.equal(await orderStatus(db, 20), "refunded");

    // Unpaid attempts and unknown references cannot be refunded.
    await addPaystackOrder(db, 21);
    assert.equal((await refund(21, "ref:C", 1000)).rows[0].result.reason, "payment_not_paid");
    assert.equal((await db.query(`select public.record_paystack_refund_atomic('NUE-nope', 'ref:D', 1000, 'NGN') as result`)).rows[0].result, null);
    assert.equal((await db.query(`select count(*)::integer as count from public.payment_refunds`)).rows[0].count, 2);
  } finally {
    await db.close();
  }
});

test("gap 3 (SQL): orders with money attached cannot be deleted", async () => {
  const db = await databaseWithMigration();
  const remove = (n) => db.query(`select public.delete_admin_order('${uuid(n)}', 'NUE-${n}') as result`);
  try {
    await addPaystackOrder(db, 30, { orderStatus: "paid", paymentStatus: "paid", verification: "verified" });
    await assert.rejects(remove(30), /PAID_ORDER_DELETE_FORBIDDEN/);
    await addPaystackOrder(db, 31, { orderStatus: "refunded", paymentStatus: "refunded", verification: "verified" });
    await assert.rejects(remove(31), /PAID_ORDER_DELETE_FORBIDDEN/);
    await addPaystackOrder(db, 32);
    await assert.rejects(remove(32), /PAYMENT_IN_PROGRESS_DELETE_FORBIDDEN/);
    assert.equal((await db.query(`select count(*)::integer as count from public.orders`)).rows[0].count, 3);

    await addPaystackOrder(db, 33, { createdAt: "now() - interval '2 days'" });
    assert.equal((await remove(33)).rows[0].result.deleted, true);
    await db.exec(`insert into public.orders (id, order_reference, payment_method, payment_status, subtotal_kobo, total_kobo)
      values ('${uuid(34)}', 'NUE-34', 'whatsapp', 'unpaid', 1000, 1000)`);
    assert.equal((await remove(34)).rows[0].result.deleted, true);
  } finally {
    await db.close();
  }
});

test("gap 6 (SQL): the rate limiter counts per hashed subject and window", async () => {
  const db = await databaseWithMigration();
  const hit = (hash) => db.query(`select public.consume_rate_limit('checkout', '${hash}', 3, 600) as allowed`).then((r) => r.rows[0].allowed);
  try {
    const a = await hashSubject("1.1.1.1");
    const b = await hashSubject("2.2.2.2");
    assert.deepEqual([await hit(a), await hit(a), await hit(a), await hit(a)], [true, true, true, false]);
    assert.equal(await hit(b), true);
    await assert.rejects(db.query(`select public.consume_rate_limit('checkout', '1.1.1.1', 3, 600)`), /Invalid rate-limit request/);
    const row = (await db.query(`select subject_hash from private.request_rate_limits limit 1`)).rows[0];
    assert.match(row.subject_hash, /^[0-9a-f]{64}$/);
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------------------
// Gap 5: the standalone create-order endpoint is gone.
// ---------------------------------------------------------------------------
test("gap 5: no public create-order function remains configured or on disk", async () => {
  await assert.rejects(read("supabase/functions/create-order/index.js"), { code: "ENOENT" });
  assert.doesNotMatch(await read("supabase/config.toml"), /\[functions\.create-order\]/);
});
