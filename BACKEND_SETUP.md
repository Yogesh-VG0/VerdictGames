# Backend setup and deployment

[Technical reference](DOCUMENTATION.md) · [Local development](docs/development/local.md) · [Environment and configuration](docs/reference/configuration.md) · [Operations and script catalogue](docs/reference/scripts.md)

## Prerequisites

Use Node.js 24, npm 9 or newer and Git. Local full-stack verification also requires Docker, the Supabase CLI and Chrome or the browser configured by the repo's Playwright verification workflow. The CI pins the Supabase CLI and Playwright package in the [security workflow](.github/workflows/security-regression.yml). Use the lockfile and run `npm ci --ignore-scripts`. Bare development starts the UI and fallback surfaces. A populated catalogue and account flows require an isolated backend.

## Isolated local Supabase

1. From the checkout root, run `supabase start` using a local Docker context. The checked-in config supplies API port 54321, PostgreSQL 54322, Studio 54323 and the local mail UI 54324. Check for existing listeners first. A local stack can contain other development data, so use an isolated checkout or approved disposable stack for replay and restore exercises.
2. Use `supabase status` locally to obtain the development connection and app keys. Never copy its output into reports. The [environment example](.env.example) gives variable names. Set the exact browser origin used for local Auth.
3. Run `npm run dev` for hot reload or use the guarded local wrapper below. The wrapper accepts loopback services, loads local credentials from the CLI and sets up its verification listener on port 3100.
4. Choose a small permitted fixture or synthetic sample. Configure provider credentials only for tests that intentionally access a provider. For Auth and privacy tests, prefer CI's synthetic fixtures and local mail.

```sh
npm ci --ignore-scripts
supabase start
node scripts/with-local-supabase.mjs build
node scripts/with-local-supabase.mjs start
```

Use [127.0.0.1:3100](http://127.0.0.1:3100) with the wrapper. For manual development, copy `.env.example` to `.env.local`, set the loopback values, and open [localhost:3000](http://localhost:3000). Use one hostname consistently for the browser and callbacks.

## Fresh hosted project

1. Confirm the owner-approved project, data region, operating budget, intended use and recovery requirements. The incumbent Vercel functions and Supabase project are in Tokyo. An isolated replacement environment requires its own acceptance plan.
2. Create the Supabase project using authorized credentials. Record the environment identity and migration ledger privately. Obtain a browser publishable/legacy anonymous value compatible with the app variable, a server service-role value, and a restricted direct or session database connection for approved operations. The privileged connection and service-role value must stay server-side.
3. Replay the [ordered 55-migration chain](docs/reference/database-behavior.md#ordered-migrations) against a disposable baseline first. For a fresh hosted install use a reviewed, ledgered Supabase migration procedure, confirm the destination ref outside provider logs, and reconcile any pre-existing platform migration entries. Inspect later staged SQL before inclusion. The repo contains an ordered bootstrap helper, `node scripts/apply-schema.mjs`, which sends each file in order and keeps no migration ledger. Use it only for an explicitly approved fresh target and track completion independently. Existing databases require an assessed delta or migration repair review. The old `supabase/schema.sql` snapshot omits later migrations.
4. Configure separate Preview, test and production environment values. Use the smallest server privileges necessary. Verify anonymous and authenticated grants, the Auth trigger, storage controls and fresh-project data projection before importing anything. [Schema dictionary](docs/reference/database-tables.md) · [RLS and functions](docs/reference/database-behavior.md)

## Auth, Storage and administrators

| Area | Setup and verification |
| --- | --- |
| Application origin | Set `NEXT_PUBLIC_SITE_URL` and the Supabase Auth Site URL to the intended canonical origin. Allow the exact approved callback path on that origin and isolated local/preview origins as needed. The OAuth flow returns through `/api/auth/callback` for code exchange and validates the application-relative redirect. |
| Email confirmation | Use the approved templates compatible with the confirmation UI. Signup and resend use the explicit confirmation flow. Verify the delivered message through an isolated mailbox before enabling hosted send. A previewing mail client should never consume the confirmation or recovery secret just by visiting a GET. |
| Password recovery | Verify explicit email-code entry, new password validation, one-time use, safe redirect and updated session. The client supports applicable legacy PKCE link behavior. Hosted SMTP and Auth settings belong in the provider dashboard and private recovery inventory. |
| OAuth | Enable only the provider identities intended for the environment, including Google/Discord when configured. Register the Supabase project's provider callback with the provider, and permit the application's callback in Supabase Auth. Verify an actual round trip per enabled provider. |
| Avatars | Ordered migrations create the bucket and object policies. `SUPABASE_AVATAR_BUCKET` defaults to the application bucket `avatars`. If configured differently, review compatible bucket policy and URLs separately. The settings route accepts JPEG, PNG or WebP up to 2 MB and verifies identity before writing the user's object. |
| Administrator | Use the normal Auth signup/bootstrap path first. In the approved environment, promote only the verified application profile to `role = 'admin'` through a trusted privileged channel, and verify the UI and server denial for a normal account. Browser-supplied metadata cannot promote users. `ADMIN_EMAILS` is a legacy helper and does not grant access to current admin APIs. |

## Providers and initial catalogue

1. Add `RAWG_API_KEY` for RAWG ingestion and scheduled metadata discovery. For IGDB supply a Twitch client ID and secret from the approved app registration. The integration obtains and reuses a client-credentials token. Where available use `STEAM_API_KEY` for Web API evidence. Public Steam storefront and review requests and GX feeds use their provider-specific clients and policies. For optional Cloudinary admin uploads configure the server-side credentials. [Provider contracts](docs/reference/providers.md)
2. Verify a known title by matching edition, title, developer, store and source ID. For a single game, the authenticated admin search preview and import/re-ingest workflows expose candidates before writes. For authorized server automation, `POST /api/ingest/game` accepts a query and optional force-refresh flag. The batch route accepts at most 50 queries. Both require the server cron authorization and RAWG configuration. [API contracts](docs/reference/api.md)
3. For a file import, provide your own newline-delimited input. Preflight with a small approved sample and dry run. The default file name is historical and may be absent. The CLI validates candidate identities, preserves a resume checkpoint, and writes failure evidence. A dry run still needs appropriate connection configuration. On Windows, use the same environment naming as the DB connector and quote paths containing spaces.
4. Seed system-managed lists only once eligible canonical games and the preview validation are in place. The admin seed endpoints provide a plan/result interface. The native curated workflow has its own flag and guard. Keep custom lists and authored placements separate from automated curation. Inspect row counts, lifecycle filters and collisions before accepting a seed.
5. Recheck game detail, search, Explore, calendar, snapshots, Related Games and sitemap. Review mismatches and missing provider evidence. Use targeted backfill only after recording the scope and checking its write budget.

```sh
npm run import:games:file -- --file=fixtures/approved-titles.txt --limit=5 --dry-run
```

The example uses an operator-supplied input file. Only remove `--dry-run` for a reviewed target and candidate set.

## Scheduled maintenance and protected routes

The incumbent owner is native GitHub Actions. The filenames beginning `heroku-` are compatibility names for Node scripts used by the workflow. Vercel's checked-in Cron list is empty. Never operate two schedulers against the same slot.

The [native workflow](.github/workflows/scheduled-maintenance.yml) has a master `CATALOGUE_CRON_ENABLED` gate and additional flags for player, review, curated, mobile, upcoming, and follow-up jobs. The `CATALOGUE_SITEMAP_CRON_ENABLED` and current-inventory IGDB flags are independent. Standard discovery, Trending, enrichment, upcoming, mobile, reporting and IGDB evidence use different scheduled slots. The resolver checks schedule, actor or operator, flags and ownership. Live readiness and provider checks can defer optional workloads. An exited job does not prove a write took place.

Configure repository secrets only for the jobs being authorized. Common inputs are `SUPABASE_DB_URL`, `RAWG_API_KEY`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `STEAM_API_KEY` and, for approved pressure checks, `SUPABASE_METRICS_API_KEY`. Readiness receipts, authorization flags and future-slot ownership plans are repository variables where the workflow expects them. Source mutation proofs are server or workflow secrets. Keep the [external scheduler](ops/maintenance-cron/README.md) dormant unless the exact future plan is separately authorized.

Protected HTTP cron and ingest handlers verify `Authorization: Bearer <CRON_SECRET>`. The secret is server-side. The native Actions DB path does not need to call the HTTP cron routes. Avoid query-string secrets and manual replays of historical slots. For a manual operation use the approved job and current actor/lease rules, and reconcile its scheduler receipt.

## Vercel, domains and staged Cloudflare

1. On the approved Vercel project, connect the repository and confirm `main` tracks production. The configuration enables Git builds on `main`, uses Tokyo for functions and schedules no Vercel cron. Provider-side settings and separate Vercel scopes can differ, so inspect them before a build or merge. Confirm Hobby headroom for each incremental resource affected.
2. Supply scoped environment settings before the build. In the isolated environment verify [quality and security gates](docs/development/local.md#verification-commands), route output, provider fallback and two-user identity boundaries. A preview's host login is separate from app Auth.
3. Map the approved production hostnames. For the incumbent, `www.verdict.games` is canonical and the apex redirects. Before accepting a release, match the deployment commit and aliases, then verify robots, sitemap, homepage, a known detail and anonymous private denial. Record a viable prior deployment as a code rollback.
4. Treat [Cloudflare catalogue staging](ops/catalogue/README.md) as a separate program. A reviewed D1 database and writer, Static Assets bundle, Worker-first routes, admission binding, generation certificate and visibility enforcement must agree. Never bootstrap public routes from an archive. Preserve incumbent private/account paths, rollback and read quotas. DNS, external scheduler, source guards, indexed Newest, the durable sitemap and provider publication have distinct activation gates. [Current status and open decisions](DOCUMENTATION.md#production-status)

## Verification and troubleshooting

| Symptom | Check |
| --- | --- |
| Bare UI opens with an empty catalogue | Confirm local keys and fixture/import results. An isolated build is expected to run without production data. |
| Auth callback loops or lands on the wrong host | Check the exact app origin, Supabase Site URL, provider callback and redirect allowlist. Check local hostname consistency and PKCE cookie state. Verify email templates separately. |
| Account fields are missing or API returns 401/403 | Check that Auth resolves the account, the migration trigger produced its profile, and the requested operation uses the correct owner or admin role. Inspect synthetic fixtures before attempting hosted data repair. |
| SQL schema errors or a missing RPC | Compare the actual migration ledger and intended install scope with the ordered reference. Capture a read-only receipt before changes. Do not rerun the full chain on a populated database. |
| 503 or empty provider data | Separate confirmed absence from dependency failure. Check provider configuration, timeouts, budgets, cache age and the corresponding scheduler or server logs. Verify common integration errors with isolated responses. |
| Desktop containers cannot start | Check local Docker health, listener conflicts and public registry access. Use a clean disposable environment or a normal CI rerun. Preserve the required security suite. |
| Scheduler skipped or aborted | Read the owner, attempt, configuration, readiness, lease, quota and provider reasons in order. A genuine outage deferral can be normal. Do not widen batch size or override gates to clear a skipped run. |
| Site content or sitemap differs across hosts | Check canonical origin, alias assignment, cache directives, request time and authoritative snapshot state. A certified sitemap has additional visibility/expiry checks. |

## Recovery and rollback

A code rollback reassigns a known-good deployment. An operational rollback coordinates paused writers, supported database inverse or recovery point, verification and alias changes. A D1 fallback must still honor current withdrawals. Never treat a historical archive, isolated replay or provider-generated snapshot as a full current recovery point without verification.

The recovery boundary includes PostgreSQL, Auth, roles, managed settings, Vault, Storage bytes and scheduler state. Use an approved single snapshot window, encrypted storage, checksum verification from the offsite copy, and an isolated restore. The bounded capture tooling withholds incomplete output on pressure, deadline or byte-cap failure. [Operational procedures](ops/catalogue/README.md) · [Historical recovery guidance](docs/archive/audits/2026-11-14/RECOVERY_RUNBOOK.md)
