// Meal Plan v2, Cycle 12 (12.3): quote latency on the seeded catalog.
//
// Replays the real migration chain + supabase/seed.sql in PGlite, gives the
// five seeded plans full schedules from the seeded meals (the seed ships them
// hidden and empty), publishes them, and then times the real
// `quote-meal-plan` work (`quoteMealPlans` → loader → engines → public shape)
// over a read-only SQL client running as service_role:
//   - cold: the first quote in a fresh process (module JIT, empty plan cache);
//   - warm: median of repeated single-plan quotes;
//   - batch: median of 5-plan quotes;
// each with no allergies and with dairy (swaps). It also EXPLAINs every
// loader query. Local, in-process evidence only: there is no network,
// PostgREST, Edge runtime or hosted database in these numbers.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { quoteMealPlans } from "../supabase/functions/quote-meal-plan/handler.js";
import { createLoaderClient, openSupabaseChain } from "./pglite-supabase-chain.mjs";

const OWNER = "12000000-0000-4000-8000-0000000000aa";
const WARM_RUNS = Number.parseInt(process.env.NUEDE_QUOTE_RUNS ?? "", 10) || 50;
const output = path.resolve("coverage/meal-plans-v2");

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const round = (value) => Math.round(value * 100) / 100;

const db = await openSupabaseChain({ seed: true });
try {
  await db.query("insert into auth.users (id, email) values ($1, 'perf-owner@example.com')", [OWNER]);
  await db.query("insert into public.admin_users (id, email, role, is_active) values ($1, 'perf-owner@example.com', 'owner', true)", [OWNER]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
  // Fixture only: the seed leaves allergens unconfirmed, and publishing needs them confirmed.
  await db.query("update public.products set allergens_confirmed = true");
  await db.query("update public.product_variants set allergens_confirmed = true");
  const meals = (await db.query("select id from public.products where product_type = 'standard' and status = 'available' and price_kobo is not null order by sort_order, id")).rows.map((row) => row.id);
  const plans = (await db.query("select id, slug, duration_days, included_slots from public.meal_plans order by sort_order")).rows;
  let cursor = 0;
  for (const plan of plans) {
    const items = [];
    for (let day = 1; day <= plan.duration_days; day += 1) {
      for (const slot of plan.included_slots) items.push({ day_number: day, meal_slot: slot, product_id: meals[cursor++ % meals.length], variant_id: null });
    }
    await db.query("select public.save_meal_plan_schedule($1, $2, $3, $4::jsonb)", [plan.id, plan.duration_days, plan.included_slots, JSON.stringify(items)]);
    await db.query("update public.meal_plans set status = 'available' where id = $1", [plan.id]);
  }
  const catalog = (await db.query(`select
      (select count(*)::int from public.products) as products,
      (select count(*)::int from public.products where status = 'available') as available_products,
      (select count(*)::int from public.product_variants) as variants,
      (select count(*)::int from public.meal_costs) as costs,
      (select count(*)::int from public.meal_plan_items) as plan_items`)).rows[0];

  const queries = [];
  const client = createLoaderClient(db, { onQuery: (query) => queries.push(query) });
  const time = async (body) => {
    const started = performance.now();
    const result = await quoteMealPlans(body, client);
    const ms = performance.now() - started;
    for (const quote of result.quotes) if (quote.error) throw new Error(`Quote failed for ${quote.id}: ${quote.error}`);
    return ms;
  };
  const one = { mealPlanIds: [plans[0].id], allergies: [] };
  const five = { mealPlanIds: plans.slice(0, 5).map((plan) => plan.id), allergies: [] };

  queries.length = 0;
  const cold = await time(one);
  const coldQueries = queries.length;
  const measure = async (body) => {
    const runs = [];
    for (let run = 0; run < WARM_RUNS; run += 1) runs.push(await time(body));
    return { medianMs: round(median(runs)), maxMs: round(Math.max(...runs)), runs: WARM_RUNS };
  };
  const warm = await measure(one);
  const warmDairy = await measure({ ...one, allergies: ["dairy"] });
  queries.length = 0;
  await time(five);
  const batchQueries = queries.length;
  const batch = await measure(five);
  const batchDairy = await measure({ ...five, allergies: ["dairy"] });

  // Plans for every loader query, as the service role runs them.
  const explains = [];
  queries.length = 0;
  await time(five);
  for (const query of [...queries]) {
    const plan = (await db.query(`explain ${query.sql}`, query.params)).rows.map((row) => row["QUERY PLAN"]);
    explains.push({ table: query.table, ms: round(query.ms), plan: plan.slice(0, 3) });
  }

  const report = {
    scope: "In-process PGlite (real migration chain + seed.sql), real quote handler logic and loader SQL as service_role. No network, PostgREST, Edge runtime or hosted database.",
    measuredAt: new Date().toISOString(),
    catalog,
    cold: { ms: round(cold), queries: coldQueries },
    warmSinglePlan: warm,
    warmSinglePlanDairy: warmDairy,
    batchFivePlans: { ...batch, queries: batchQueries },
    batchFivePlansDairy: batchDairy,
    explains,
  };
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "quote-latency.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await db.close();
}
