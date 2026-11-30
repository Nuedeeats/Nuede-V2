import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { BEST_SELLER_LIMIT, BEST_SELLER_MODES, normalizeBestSellerRanking, selectBestSellers } from "../packages/domain/src/bestSellers.js";
import { isCustomerVisible, previewBestSellers } from "../apps/admin/src/features/catalog/utils/bestSellerUtils.js";
import { openSupabaseChain, queryAs } from "./pglite-supabase-chain.mjs";

// Best sellers on the storefront home page: automatic from recent sales, with
// admin picks (products.is_featured) overriding the ranking. The database
// checks replay the REAL migration chain and seed in PGlite; they are strong
// local evidence, not a substitute for `npm run db:test` on real Supabase.

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const meal = (id, extra = {}) => ({ id, name: `Meal ${id}`, ...extra });

// ---------------------------------------------------------------------------
// Shared selection rule
// ---------------------------------------------------------------------------

test("visible admin picks override the sales ranking and keep menu order", () => {
  const products = [meal("a"), meal("b", { isFeatured: true }), meal("c"), meal("d", { isFeatured: true })];
  const result = selectBestSellers({ products, ranking: [{ productId: "c", rank: 1 }, { productId: "a", rank: 2 }] });
  assert.equal(result.mode, BEST_SELLER_MODES.manual);
  assert.deepEqual(result.products.map((product) => product.id), ["b", "d"]);
});

test("without picks, meals follow the sales ranking and skip meals not on the menu", () => {
  const products = [meal("a"), meal("b"), meal("c")];
  const ranking = [{ productId: "c", rank: 1 }, { productId: "gone", rank: 2 }, { productId: "a", rank: 3 }, { productId: "c", rank: 4 }];
  const result = selectBestSellers({ products, ranking });
  assert.equal(result.mode, BEST_SELLER_MODES.automatic);
  assert.deepEqual(result.products.map((product) => product.id), ["c", "a"]);
});

test("with no picks and no sales, the first menu meals show but are not best sellers", () => {
  const products = Array.from({ length: 12 }, (_, index) => meal(String(index)));
  const result = selectBestSellers({ products, ranking: [] });
  assert.equal(result.mode, BEST_SELLER_MODES.none);
  assert.equal(result.products.length, BEST_SELLER_LIMIT);
  assert.equal(result.products[0].id, "0");
  assert.equal(selectBestSellers({ products: undefined }).mode, BEST_SELLER_MODES.none);
});

test("picks and ranking are both capped at the section limit", () => {
  const products = Array.from({ length: 12 }, (_, index) => meal(String(index), { isFeatured: true }));
  assert.equal(selectBestSellers({ products }).products.length, BEST_SELLER_LIMIT);
  const ranking = products.map((product, index) => ({ productId: product.id, rank: index + 1 }));
  assert.equal(selectBestSellers({ products: products.map(({ isFeatured, ...rest }) => (void isFeatured, rest)), ranking }).products.length, BEST_SELLER_LIMIT);
});

test("database ranking rows are normalized, validated and sorted by rank", () => {
  assert.deepEqual(normalizeBestSellerRanking([
    { product_id: "b", sales_rank: 2 }, { product_id: "a", sales_rank: 1 }, { product_id: null, sales_rank: 3 }, { product_id: "x", sales_rank: "bad" }, null,
  ]), [{ productId: "a", rank: 1 }, { productId: "b", rank: 2 }]);
  assert.deepEqual(normalizeBestSellerRanking(null), []);
});

// ---------------------------------------------------------------------------
// Admin preview
// ---------------------------------------------------------------------------

test("admin preview matches customer visibility and reports picks customers cannot see", () => {
  const enabled = { is_enabled: true };
  const rows = [
    { id: "p1", name: "Zobo", sort_order: 20, status: "available", is_featured: true, category: enabled },
    { id: "p2", name: "Akara", sort_order: 10, status: "hidden", is_featured: true, category: enabled },
    { id: "p3", name: "Moi moi", sort_order: 10, status: "available", is_featured: true, category: { is_enabled: false } },
    { id: "p4", name: "Jollof", sort_order: 5, status: "sold_out", is_featured: false, category: enabled },
  ];
  assert.equal(isCustomerVisible(rows[0]), true);
  assert.equal(isCustomerVisible(rows[1]), false);
  assert.equal(isCustomerVisible(rows[2]), false);
  const preview = previewBestSellers(rows, [{ productId: "p4", rank: 1 }]);
  assert.equal(preview.mode, BEST_SELLER_MODES.manual);
  assert.deepEqual(preview.products.map((product) => product.id), ["p1"]);
  assert.deepEqual(preview.hiddenPicks.map((product) => product.id).sort(), ["p2", "p3"]);
  assert.equal(preview.canPickMore, true);

  const onlyHiddenPicks = previewBestSellers(rows.filter((row) => row.id !== "p1"), [{ productId: "p4", rank: 1 }]);
  assert.equal(onlyHiddenPicks.mode, BEST_SELLER_MODES.automatic, "invisible picks must not switch the home page to manual");
  assert.deepEqual(onlyHiddenPicks.products.map((product) => product.id), ["p4"]);
});

test("admin preview stops further picks at the limit", () => {
  const rows = Array.from({ length: BEST_SELLER_LIMIT }, (_, index) => ({ id: `p${index}`, name: `Meal ${index}`, sort_order: index, status: "available", is_featured: true, category: { is_enabled: true } }));
  assert.equal(previewBestSellers(rows).canPickMore, false);
  assert.equal(previewBestSellers(rows.slice(1)).canPickMore, true);
});

// ---------------------------------------------------------------------------
// Storefront and admin wiring
// ---------------------------------------------------------------------------

test("storefront and admin load the pick flag and the public ranking", async () => {
  const [storefrontApi, adminApi, home, entry, main] = await Promise.all([
    read("apps/storefront/src/features/menu/api/menuApi.js"),
    read("apps/admin/src/features/catalog/api/catalogApi.js"),
    read("apps/storefront/src/pages/HomePage.jsx"),
    read("apps/storefront/src/entry-server.jsx"),
    read("apps/storefront/src/main.jsx"),
  ]);
  for (const source of [storefrontApi, adminApi]) {
    assert.match(source, /"is_featured"/);
    assert.match(source, /rpc\("get_storefront_best_sellers"/);
  }
  assert.match(home, /useBestSellers\(menu\)/);
  assert.match(entry, /menuQueryKeys\.bestSellers/);
  assert.match(main, /menuQueryKeys\.bestSellers/);
});

// ---------------------------------------------------------------------------
// Database function on the replayed migration chain
// ---------------------------------------------------------------------------

const ORDER = {
  recentA: "71000000-0000-4000-8000-000000000001",
  recentB: "71000000-0000-4000-8000-000000000002",
  old: "71000000-0000-4000-8000-000000000003",
  pending: "71000000-0000-4000-8000-000000000004",
};
const PRODUCT = {
  chicken: "20000000-0000-4000-8000-000000000001", // available
  soldOut: "20000000-0000-4000-8000-000000000002", // sold_out
  third: "20000000-0000-4000-8000-000000000003", // available
  hidden: "20000000-0000-4000-8000-000000000004", // hidden
  sixth: "20000000-0000-4000-8000-000000000006", // available
};

/** Inserts paid, old and pending cart orders with known item quantities. */
async function insertSales(db) {
  await db.exec(`
    insert into public.orders (
      id, order_reference, order_type, customer_name, customer_phone, delivery_address,
      delivery_zone_id, delivery_zone_name, payment_method, payment_status, fulfilment_status,
      subtotal_kobo, delivery_fee_kobo, total_kobo, nutrition_completeness, created_at
    ) values
      ('${ORDER.recentA}', 'NUE-BS-A', 'cart', 'Best A', '08000000001', 'A Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 900000, 100000, 1000000, 'unavailable', now() - interval '3 days'),
      ('${ORDER.recentB}', 'NUE-BS-B', 'cart', 'Best B', '08000000002', 'B Street', null, 'Zone', 'paystack', 'paid', 'confirmed', 900000, 100000, 1000000, 'unavailable', now() - interval '4 days'),
      ('${ORDER.old}', 'NUE-BS-OLD', 'cart', 'Best Old', '08000000003', 'C Street', null, 'Zone', 'paystack', 'paid', 'delivered', 900000, 100000, 1000000, 'unavailable', now() - interval '45 days'),
      ('${ORDER.pending}', 'NUE-BS-PENDING', 'cart', 'Best Pending', '08000000004', 'D Street', null, 'Zone', 'paystack', 'pending', 'pending', 900000, 100000, 1000000, 'unavailable', now() - interval '1 day');

    insert into public.order_items (order_id, product_id, product_name, unit_base_price_kobo, quantity, line_total_kobo) values
      ('${ORDER.recentA}', '${PRODUCT.third}', 'Third', 100000, 5, 500000),
      ('${ORDER.recentA}', '${PRODUCT.chicken}', 'Chicken', 100000, 2, 200000),
      ('${ORDER.recentB}', '${PRODUCT.chicken}', 'Chicken', 100000, 1, 100000),
      ('${ORDER.recentB}', '${PRODUCT.hidden}', 'Hidden', 100000, 10, 1000000),
      ('${ORDER.recentB}', '${PRODUCT.soldOut}', 'Sold out', 100000, 1, 100000),
      ('${ORDER.old}', '${PRODUCT.sixth}', 'Old favourite', 100000, 50, 5000000),
      ('${ORDER.pending}', '${PRODUCT.sixth}', 'Unpaid', 100000, 30, 3000000);

    insert into public.payments (
      order_id, payment_method, provider, amount_kobo, status, provider_reference,
      verification_status, verified_at, provider_transaction_id, provider_status,
      provider_amount_kobo, provider_currency, last_event_at
    ) values
      ('${ORDER.recentA}', 'paystack', 'paystack', 1000000, 'paid', 'BS-A', 'verified', now() - interval '3 days', 7100001, 'success', 1000000, 'NGN', now() - interval '3 days'),
      ('${ORDER.recentB}', 'paystack', 'paystack', 1000000, 'paid', 'BS-B', 'verified', now() - interval '4 days', 7100002, 'success', 1000000, 'NGN', now() - interval '4 days'),
      ('${ORDER.old}', 'paystack', 'paystack', 1000000, 'paid', 'BS-OLD', 'verified', now() - interval '45 days', 7100003, 'success', 1000000, 'NGN', now() - interval '45 days'),
      ('${ORDER.pending}', 'paystack', 'paystack', 1000000, 'pending', 'BS-PENDING', 'unverified', null, 7100004, 'pending', 1000000, 'NGN', now() - interval '1 day');
  `);
}

test("get_storefront_best_sellers ranks recent paid sales without exposing private data", async (t) => {
  const db = await openSupabaseChain({ seed: true });
  t.after(() => db.close());

  await t.test("the migration starts every environment in automatic mode", async () => {
    const before = await openSupabaseChain({ seed: false, upTo: "20261130000300_meal_plan_v2_admin_visibility.sql" });
    try {
      await before.exec("update public.products set is_featured = true where id in (select id from public.products limit 2)");
      await before.exec(await read("supabase/migrations/20261201000100_storefront_best_sellers.sql"));
      assert.equal((await before.query("select count(*)::int as count from public.products where is_featured")).rows[0].count, 0);
    } finally {
      await before.close();
    }
    assert.equal((await db.query("select count(*)::int as count from public.products where is_featured")).rows[0].count, 0, "seed must not pre-pick meals");
  });

  await t.test("it is a narrow security-definer function guests may execute", async () => {
    const { rows } = await db.query(`
      select prosecdef as definer, proconfig as config,
        has_function_privilege('anon', oid, 'EXECUTE') as anon_execute,
        has_function_privilege('authenticated', oid, 'EXECUTE') as authenticated_execute
      from pg_proc where oid = 'public.get_storefront_best_sellers(integer)'::regprocedure`);
    assert.equal(rows[0].definer, true);
    assert.ok(rows[0].config.includes("search_path=\"\""));
    assert.equal(rows[0].anon_execute, true);
    assert.equal(rows[0].authenticated_execute, true);
  });

  await t.test("with no sales it returns nothing", async () => {
    const result = await queryAs(db, "anon", "select * from public.get_storefront_best_sellers(8)");
    assert.deepEqual(result.rows, []);
  });

  await insertSales(db);

  await t.test("guests get ids and ranks only, best first, from recent paid sales of visible meals", async () => {
    const result = await queryAs(db, "anon", "select * from public.get_storefront_best_sellers(8)");
    assert.equal(result.error, undefined, result.error?.message);
    assert.deepEqual(result.rows, [
      { product_id: PRODUCT.third, sales_rank: 1 },
      { product_id: PRODUCT.chicken, sales_rank: 2 },
      { product_id: PRODUCT.soldOut, sales_rank: 3 },
    ]);
    assert.deepEqual(Object.keys(result.rows[0]).sort(), ["product_id", "sales_rank"], "no quantities or revenue");
  });

  await t.test("the limit is respected and clamped", async () => {
    assert.equal((await queryAs(db, "anon", "select * from public.get_storefront_best_sellers(1)")).rows.length, 1);
    assert.equal((await queryAs(db, "anon", "select * from public.get_storefront_best_sellers(0)")).rows.length, 1);
    assert.equal((await queryAs(db, "anon", "select * from public.get_storefront_best_sellers(null)")).rows.length, 3);
  });

  await t.test("meals leave the ranking when hidden or their category is disabled", async () => {
    await db.exec("begin");
    try {
      await db.exec(`update public.products set status = 'hidden' where id = '${PRODUCT.third}'`);
      const hidden = await db.query("select product_id from public.get_storefront_best_sellers(8)");
      assert.ok(!hidden.rows.some((row) => row.product_id === PRODUCT.third));
      await db.exec(`update public.categories set is_enabled = false where id = (select category_id from public.products where id = '${PRODUCT.chicken}')`);
      const disabled = await db.query("select product_id from public.get_storefront_best_sellers(8)");
      assert.ok(!disabled.rows.some((row) => row.product_id === PRODUCT.chicken));
    } finally {
      await db.exec("rollback");
    }
  });

  await t.test("the underlying sales data stays closed to guests", async () => {
    for (const sql of ["select * from private.product_sales", "select * from private.analytics_eligible_sales", "select * from public.order_items"]) {
      const result = await queryAs(db, "anon", sql);
      assert.ok(result.error, `${sql}: expected a permission error`);
      assert.equal(result.error.code, "42501", sql);
    }
  });
});
