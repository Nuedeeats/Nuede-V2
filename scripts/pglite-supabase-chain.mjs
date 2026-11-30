// Meal Plan v2, Cycle 12: replays the REAL migration chain (and optionally
// supabase/seed.sql) in embedded PostgreSQL (PGlite), with small stand-ins for
// the parts of Supabase the migrations reference: the anon/authenticated/
// service_role roles, auth.users and auth.uid(), the storage tables, the
// extensions schema and the supabase_realtime publication.
//
// This is local test evidence only. It is NOT a replacement for
// `npm run db:reset && npm run db:test` on real Supabase (PostgREST, GoTrue
// and pgTAP are not involved), and it must never be pointed at a hosted
// database: it only ever opens an in-memory PGlite instance.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const root = path.resolve(import.meta.dirname, "..");
const migrationsDirectory = path.join(root, "supabase", "migrations");

/** The Supabase-provided objects the migration chain expects to exist. */
const SUPABASE_STAND_INS = `
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
  create schema extensions;
  grant usage on schema extensions to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text);
  -- Same contract as Supabase: the JWT subject of the current request, or null.
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create schema storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table storage.buckets (
    id text primary key, name text not null, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
    name text, owner uuid, metadata jsonb, created_at timestamptz default now(), updated_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
  $$;
  create publication supabase_realtime;
`;

/** Lists the migration files in the order Supabase applies them. */
export async function migrationFiles() {
  return (await readdir(migrationsDirectory)).filter((name) => /^\d{14}_.+\.sql$/.test(name)).sort();
}

/**
 * Opens an in-memory PGlite database with the full migration chain applied,
 * and `supabase/seed.sql` too when `seed` is true. Returns the database.
 */
export async function openSupabaseChain({ seed = false, upTo = null } = {}) {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  await db.exec(SUPABASE_STAND_INS);
  for (const file of await migrationFiles()) {
    if (upTo && file > upTo) break;
    const sql = await readFile(path.join(migrationsDirectory, file), "utf8");
    if (process.env.NUEDE_PGLITE_TRACE) console.error(`PGlite: applying ${file}`);
    try {
      await db.exec(sql);
    } catch (error) {
      await db.close();
      throw new Error(`Migration ${file} failed in PGlite: ${error.message}`, { cause: error });
    }
  }
  if (seed) {
    try {
      await db.exec(await readFile(path.join(root, "supabase", "seed.sql"), "utf8"));
    } catch (error) {
      await db.close();
      throw new Error(`seed.sql failed in PGlite: ${error.message}`, { cause: error });
    }
  }
  return db;
}

const API_ROLES = new Set(["anon", "authenticated", "service_role"]);
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** Quotes a trusted identifier from the loader's fixed column lists. */
function identifier(name) {
  if (!IDENTIFIER.test(name)) throw new Error(`Unsupported identifier: ${name}`);
  return `"${name}"`;
}

/**
 * Turns a PostgREST select list into SQL. Supports plain columns and one-level
 * many-to-one embeds written `alias:table(col,…)`, joined on `<alias>_id`.
 * That is exactly what `loadMealPlanQuoteContext` uses; anything else throws.
 */
function selectList(columns) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const character of columns) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) { parts.push(current.trim()); current = ""; } else current += character;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.map((part) => {
    const embed = part.match(/^([a-z_]+):([a-z_]+)\(([a-z_,]+)\)$/);
    if (!embed) return `base.${identifier(part)}`;
    const [, alias, table, inner] = embed;
    const fields = inner.split(",").map((column) => `'${column}', embedded.${identifier(column)}`).join(", ");
    return `(select json_build_object(${fields}) from public.${identifier(table)} embedded where embedded.id = base.${identifier(`${alias}_id`)}) as ${identifier(alias)}`;
  }).join(", ");
}

/**
 * A minimal, read-only stand-in for the supabase-js query builder, executing
 * as `service_role` over the PGlite chain. It implements only
 * `from().select().in()/.eq()/.maybeSingle()`, which is what the quote loader
 * calls; it lets tests and measurements run the real loader against the real
 * schema and seed. It is not PostgREST.
 */
export function createLoaderClient(db, { onQuery } = {}) {
  return {
    from(table) {
      const filters = [];
      const values = [];
      let columns = "*";
      let single = false;
      const builder = {
        select(list) { columns = list; return builder; },
        in(column, list) { values.push(list); filters.push(`base.${identifier(column)} = any($${values.length})`); return builder; },
        eq(column, value) { values.push(value); filters.push(`base.${identifier(column)} = $${values.length}`); return builder; },
        maybeSingle() { single = true; return builder; },
        async run() {
          const sql = `select ${columns === "*" ? "base.*" : selectList(columns)} from public.${identifier(table)} base${filters.length ? ` where ${filters.join(" and ")}` : ""}`;
          const started = performance.now();
          const result = await queryAs(db, "service_role", sql, values);
          onQuery?.({ table, sql, params: values, ms: performance.now() - started });
          if (result.error) return { data: null, error: result.error };
          if (single) return result.rows.length > 1 ? { data: null, error: { message: "multiple rows" } } : { data: result.rows[0] ?? null, error: null };
          return { data: result.rows, error: null };
        },
        then(resolve, reject) { return builder.run().then(resolve, reject); },
      };
      return builder;
    },
  };
}

/**
 * Runs one statement as a Supabase API role inside a transaction that is
 * always rolled back, so probes never change the shared fixture. `subject`
 * sets the JWT subject that auth.uid() returns. Resolves to
 * `{ rows }` or `{ error: { code, message } }`; it never throws for SQL errors.
 */
export async function queryAs(db, role, sql, params = [], { subject = null } = {}) {
  if (!API_ROLES.has(role)) throw new Error(`Unknown API role: ${role}`);
  await db.exec("begin");
  try {
    if (subject) await db.query("select set_config('request.jwt.claim.sub', $1, true)", [subject]);
    await db.exec(`set local role ${role}`);
    const result = await db.query(sql, params);
    return { rows: result.rows };
  } catch (error) {
    return { error: { code: error.code, message: error.message } };
  } finally {
    await db.exec("rollback");
  }
}
