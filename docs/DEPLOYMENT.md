# Deployment and launch runbook

This runbook describes the required configuration. It is not evidence of deployment.
See [Cycle 18 results](CYCLE18.md) for actual execution status. Never seed a production
database with `supabase/seed.sql`; it contains development meals, prices and stories.

## Deployment identity

Use the `IniobongP-O/Nuede-V2` repository. The existing Vercel `nuede-2` project is
linked to the different `Nuede-2` repository and must not be mistaken for a V2 deployment.
The two local app environments currently name `akerwoivvdcrdelguwdb.supabase.co`.
Confirm its production designation before applying hosted changes. Production domains,
owner identity and approved business content remain required operator inputs.

## Reproducible local verification

Use Node 24 and npm 11. Install from the repository root with `npm ci`.

```sh
npm run lint
npm test
npm run build:storefront
npm run build:admin
npm run test:secrets
npm run test:browser:cycle18
```

The browser suite defaults to installed Microsoft Edge. Set `NUEDE_BROWSER_CHANNEL=chrome`
to check installed Chrome. Supabase, Paystack and WhatsApp are mocked in that suite.
The existing `node scripts/verify-cycle17-browser.mjs` covers content mutation and privacy UI.

With a local Docker/Podman runtime:

```sh
npm run supabase:start
npm run db:reset
npm run db:test
npm run test:security:cycle3
npm run test:catalog:cycle4
npm run test:catalog:cycle5
```

These test utilities target local Supabase only. Never point their fixture writes or
reset command at production. Run the entire SQL suite, including Cycle 18's new test.

## Production Supabase migrations

1. Authenticate through `npx supabase login` or the secret `SUPABASE_ACCESS_TOKEN`.
2. Record the intended project reference and a recoverable database backup/PITR point.
3. Link with `npx supabase link --project-ref <intended-project-ref>`.
4. Run `npx supabase migration list --linked` and `npx supabase db push --dry-run`.
5. Apply `npx supabase db push` without `--include-seed`. Never run a linked reset.
6. Run `npx supabase migration list --linked` again and the read-only
   `supabase/verification/launch-readiness.sql` using a privileged SQL session.
7. Confirm the complete 15-migration chain through `20260904000400`.

The Cycle 18 hardening migration serializes new-order creation with payment-setting changes and
restricts settings writes to active owner/admin roles. The analytics migration completes order-activity
and cart/meal-plan reporting; the final migration changes public views to invoker security with
narrow guest grants/RLS (see `PUBLIC-VIEW-SECURITY.md`). Hardening does not block reconciliation
of existing Paystack attempts after a method is disabled. Missing hosted tables/RPCs
must be fixed by applying their original migrations, not recreating them manually.

## Owner, Auth, Storage and business setup

- Disable public email signup in hosted Auth. Local `config.toml` is not proof that the
  hosted Auth setting matches. No customer account flow is required.
- Create the intended owner securely in Supabase Auth. Insert its matching UUID, lowercase
  email, `role='owner'` and `is_active=true` in `admin_users` through the trusted setup process.
  Do not store the password in Git, frontend env files or this runbook.
- Set Auth Site URL to the intended admin origin and allow the actual admin redirect URLs.
  Restrict preview URLs to explicitly required environments. Verify login, refresh,
  logout, expired session, inactive owner, non-admin and editor access.
- Verify the migration-created `product-images` bucket, MIME/size restrictions and
  authenticated write policies. Test upload, replacement, invalid/oversized files,
  public image reads and broken-image fallback through the apps.
- Enter approved categories, meals, variants, add-ons, prices in integer kobo, nutrition,
  images and active delivery zones. Check all sold-out/hidden/archived/price-pending states.
- Set at least one checkout method enabled. Enable a method only after its backend
  configuration is functional. Owner/admin may change settings; editor is read-only.
- Set approved contact details and publish only approved testimonials. Do not invent
  business phone numbers, social accounts, hours, images or historical sales.

## Environment variables

| Boundary | Variables | Required | Exposure | Rules |
|---|---|---|---|---|
| Both Vercel apps | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Production | Public, not secret | Same intended Supabase backend; public/publishable key only |
| Storefront SEO | `VITE_PUBLIC_SITE_URL` | Production and Preview | Public, not secret | Permanent HTTPS root origin; no path/query/fragment, localhost, placeholder, credentials, or `*.vercel.app` domain |
| Storefront optional SEO | `VITE_GOOGLE_SITE_VERIFICATION` | Optional | Public, not secret | Real Search Console token when issued; empty is valid |
| Storefront optional contact | `VITE_CONTACT_PHONE`, `VITE_CONTACT_WHATSAPP`, `VITE_CONTACT_EMAIL`, `VITE_CONTACT_INSTAGRAM`, `VITE_CONTACT_HOURS` | Optional | Public, not secret | Approved public business values; empty values render no fake link |
| Edge runtime | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Production | Backend secret | Supabase-provided backend credentials; never Vite/Vercel frontend values |
| Edge custom secrets | `PAYSTACK_SECRET_KEY`, `NUEDE_STOREFRONT_URL`, `NUEDE_WHATSAPP_NUMBER` | Feature-dependent | Backend secret/config | Backend only; storefront URL is the final origin with trailing slash |
| Operator tooling | `SUPABASE_ACCESS_TOKEN`, database password, Vercel CLI authentication | Operational | Secret | Secure session/secret store only |

For the storefront Vercel project, open **Settings → Environment Variables** and set `VITE_PUBLIC_SITE_URL=https://YOUR-REAL-PRODUCTION-DOMAIN` for Production and Preview. This is an explicit operator action: repository code cannot configure or discover the intended external domain. Do not substitute `VERCEL_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, or a temporary deployment alias. See [Production Canonical Domain Setup](SEO.md#production-canonical-domain-setup) for validation and preview-indexing behavior.

The Vite build guard rejects arbitrary `VITE_` names while permitting Nuede's explicit
allowlist and Vercel-generated public metadata under `VITE_VERCEL_*`. Every permitted value,
including Vercel metadata, is still rejected if it matches a backend secret pattern. Production
Vercel builds reject missing/placeholder configuration. Preview uses the same canonical origin
but emits `noindex,nofollow` and a crawl-disallowing `robots.txt`. Keep other preview and
production values separate where their backend scope differs. Do not pass backend keys through
Vite to solve access errors.

## Edge Functions and Paystack

Use Paystack test mode for acceptance unless a live transaction is explicitly authorized.
Nuede uses hosted checkout and requires no Paystack frontend key. Keep one consistent
Paystack account/mode across initialization, verification and webhook configuration.

Set custom secrets securely in Supabase or use
`npx supabase secrets set --env-file <secure-backend-env-file>` without printing its contents.
Hosted Supabase supplies its own `SUPABASE_*` runtime values. Deploy every repository function:

```sh
npx supabase functions deploy create-order --project-ref <intended-project-ref>
npx supabase functions deploy create-whatsapp-order --project-ref <intended-project-ref>
npx supabase functions deploy initialize-paystack --project-ref <intended-project-ref>
npx supabase functions deploy verify-paystack-payment --project-ref <intended-project-ref>
npx supabase functions deploy paystack-webhook --project-ref <intended-project-ref>
```

Use the JavaScript entrypoints and JWT settings in `supabase/config.toml`. Guest commerce
endpoints validate untrusted input; webhook authentication is HMAC SHA-512 over the raw
body. Do not place a login-only gateway in front of the provider webhook.

Set Paystack webhook to `https://<project-ref>.supabase.co/functions/v1/paystack-webhook`.
The callback derives from `NUEDE_STOREFRONT_URL` and must resolve to the storefront `/payment`.
Check the actual provider delivery log: valid delivery, invalid signature, unknown reference,
wrong amount/currency, duplicate and concurrent delivery. Inspect database evidence after
each case; a 200 response alone is insufficient. Keep failed/unknown attempts out of revenue.

## Meal Plan v2 (allergen swaps, calculated prices, margin protection)

Release Meal Plan v2 Cycles 9–12 **together**: the server, storefront and admin must agree
on calculated plan prices and the `quoteSignature` checkout contract. Cycles 6–7 (schema and
admin data entry) can go first so the client can enter data. Complete
[the client data-readiness checklist](MEAL-PLAN-V2-CLIENT-CHECKLIST.md) before customers see v2.

**1. Migrations, in this order** (all additive; `db push` applies them by timestamp after the
`20261126000100` payment-integrity migration). The full chain is now 27 files, not the
15 named under "Production Supabase migrations" above.

| Order | Migration | What it does |
|---|---|---|
| 1 | `20261130000100_meal_plan_v2_foundation.sql` | `products.meal_slots` (+ one-off backfill from current schedules), admin-only `meal_costs` and `meal_plan_pricing_settings` (row created with every rule off), order and order-item snapshot columns, audit |
| 2 | `20261130000200_meal_plan_v2_orders.sql` | `create_order_atomic` persists swaps and the price snapshot; the publish guard requires meal prices instead of a plan price |
| 3 | `20261130000300_meal_plan_v2_admin_visibility.sql` | analytics discount/swap figures; `list_admin_orders` gains `meal_plan_substitution_count` |

Never run `--include-seed`: the local seed sets a 10% discount and sample costs.

**2. New Edge Function.** Deploy `quote-meal-plan` (anonymous, `verify_jwt = false` in
`supabase/config.toml`; strict input, 8 KiB body cap, `meal_plan_quote` rate-limit bucket):

```sh
npx supabase functions deploy quote-meal-plan --project-ref <intended-project-ref>
```

**3. Functions to redeploy** because shared code they bundle changed:

| Function | Changed shared code it imports | Why |
|---|---|---|
| `create-whatsapp-order` | `_shared/order/*` (engine → `mealPlan`, `mealPlanQuote`, `snapshots`, `persistence`, `response`), `_shared/whatsapp.js`, `_shared/rateLimit.js`, `_shared/requestBody.js`, `packages/domain` and `packages/validation` | **Required**: swaps, calculated price, signature check, new WhatsApp lines |
| `initialize-paystack` | `_shared/order/*`, `_shared/rateLimit.js`, `_shared/requestBody.js`, packages | **Required**: same order engine; Paystack amount = calculated total |
| `verify-paystack-payment` | `_shared/rateLimit.js`, `_shared/requestBody.js` | Recommended, to keep bundles consistent. No behaviour change: new bucket and optional body limit only |
| `paystack-webhook` | `_shared/requestBody.js` | Recommended, to keep bundles consistent. No behaviour change (default limit unchanged) |

There is no `create-order` directory in `supabase/functions`. The `create-order` line in
"Edge Functions and Paystack" above is out of date; skip it.

**4. Apps.** Deploy the storefront and admin from the same revision as the functions. The
storefront build now fails if `meal_costs`, `cost_kobo`, `min_margin_bps` or
`meal_plan_pricing_flags` appear in its source or output (`scripts/storefront-cost-boundary.mjs`).

**5. Post-deploy smoke test** (test mode, one clearly labelled acceptance order):

1. Admin → Settings → Meal plan pricing shows the intended values. Meal Plans shows
   "All N plans meet your pricing rules" (or only accepted warnings).
2. As a guest, `POST /functions/v1/quote-meal-plan` with `{"mealPlanIds":["<published id>"],"allergies":[]}`
   returns 200 with `mealsTotalKobo`, `discountKobo`, `subtotalKobo`, `appliedDiscountBps` and
   `quoteSignature`, and **no** cost, margin or flag field. A body over 8 KiB returns 413.
3. As a guest, `select=*` on `meal_costs` and `meal_plan_pricing_settings`, and
   `select=meal_plan_cost_total_kobo` on `orders`, are all denied.
4. On the storefront, pick a published plan, tick an allergen it contains, and confirm the
   "Swapped" badges and the new price. Order via WhatsApp and check the message has "Meal swaps
   for your allergies" and the price lines.
5. Repeat with Paystack (test mode). The Paystack amount must equal the plan price shown plus
   delivery × plan days.
6. In admin, open both orders: the swap lines, "Meal plan price" card and internal margin
   block appear. The Orders list shows the "Allergy swaps" badge.
7. Pick an allergy combination the coverage table marks ✗. Checkout must be blocked, with the
   dietitian's number.

**6. Rollback.**
- The migrations are additive: do not reverse them. Prefer a forward fix.
- **Neutralise the pricing rules** by setting the discount to 0% and the minimum margin to 0%
  (and clearing the minimum price per meal) in Settings. Plans then cost the sum of their meals.
- **Swaps stay active.** They are a safety feature of the order engine, not a setting.
- Rolling the apps or functions back to pre-v2 code is **not** supported once the migrations
  are applied: the new engine requires a `quoteSignature` the old storefront never sends, and the old
  engine charges the deprecated `meal_plans.price_kobo`, which admins no longer maintain. Roll back all three together to a recorded v2 deployment.

## Two Vercel projects

Create two independent projects from `Nuede-V2` with the following settings:

| Setting | Storefront | Admin |
|---|---|---|
| Root directory | `apps/storefront` | `apps/admin` |
| Framework | Vite | Vite |
| Node version | 24.x | 24.x |
| Install | `cd ../.. && npm ci` | `cd ../.. && npm ci` |
| Build | `npm run build` | `npm run build` |
| Output | `dist` | `dist` |
| Outside-root source access | Enabled | Enabled |
| Domain | Intended storefront domain | Intended admin domain |

The application-root `vercel.json` files supply SPA rewrites and security headers. Configure
root directories in Project Settings, not as an unsupported `rootDirectory` vercel.json key.
The CSP permits the standard `*.supabase.co` endpoints; explicitly adjust the host allowlist
if an approved custom Supabase domain is used. Verify response headers and all asset loads
on deployed URLs. Check both apps independently; linking one CLI directory must not deploy
the other app by accident. Record project IDs, deployment IDs, Git SHA and domains.

Directly open and refresh storefront `/`, `/menu`, `/saved`, `/planner`, `/checkout` and
`/payment`. Check admin `/login`, `/dashboard`, `/menu`, `/orders`, an order detail URL,
`/analytics`, `/delivery`, `/testimonials`, `/feedback`, `/settings`. Logged-out admin
routes must reach login; backend authorization must still deny direct private requests.

## Final launch proof and evidence

Run all five customer paths against the deployed applications and intended backend:
standard/WhatsApp, standard/Paystack, grouped+variant+multiple-add-ons/Paystack,
meal-plan/WhatsApp, meal-plan/Paystack. Use a clearly identified acceptance order and
record evidence securely without customer PII or keys.

For the final Paystack order, record each handoff with PASS/FAIL/NOT RUN:

1. Product from intended Supabase; correct price, variant, add-ons and availability.
2. Cart configuration survives refresh; checkout reloads delivery and enabled methods.
3. Edge validates IDs and reprices; permanent order/items/add-ons and payment attempt exist.
4. Hosted checkout completes in the documented mode; no card data reaches Nuede.
5. Trusted verification matches reference, integer amount and NGN; paid once after replay.
6. Admin displays the same reference and immutable purchased snapshots/schedule.
7. Compare analytics against eligible distinct paid orders, purchased quantities and prices.
8. Progress Pending → Confirmed → Preparing → Ready → Out for delivery → Delivered.
9. Final order is paid and delivered; pending/failed/WhatsApp-unpaid orders contribute no revenue.

Do not insert a paid order directly as a substitute. Do not count mocked browser payments
as this proof. If access prevents execution, record **FINAL LAUNCH PROOF NOT RUN**.

## Rollback and recovery

Keep the previous application deployment IDs and database backup/PITR point before changes.
Promote only the reproducible revision whose tests and deployed smoke checks passed.
Roll back an app to its recorded deployment if necessary, while retaining security migrations
and payment webhook handling. Disabling new Paystack checkout must leave verification of
existing attempts operating. Do not reset production, delete accepted orders or remove
payment uniqueness constraints. Prefer forward corrective migrations; coordinate any database
restore with provider reconciliation so payments received after the restore point are recovered.

The final checkpoint `chore: harden and launch Nuede V2` is reserved for an actually verified
known-good launch. Do not use it for a deployment-preparation state with outstanding proof.

Configuration references: [Vercel Vite routing](https://vercel.com/docs/frameworks/frontend/vite),
[Vercel monorepo source access](https://vercel.com/docs/monorepos/monorepo-faq),
[Supabase function deployment](https://supabase.com/docs/guides/functions/deploy),
[Paystack webhooks](https://paystack.com/docs/payments/webhooks/),
[Paystack verification](https://paystack.com/docs/payments/verify-payments/).
