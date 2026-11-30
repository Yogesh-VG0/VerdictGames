# Configuration and dependencies

[Technical reference](../../DOCUMENTATION.md) · [Backend setup](../../BACKEND_SETUP.md) · [Script inventory](scripts.md)

Use Node.js 24 and npm 9 or later. [package.json](../../package.json) declares the supported runtime and ranges. [package-lock.json](../../package-lock.json) gives the exact installed versions. Set deployment variables independently for local, preview and production environments. Only values prefixed `NEXT_PUBLIC_` may reach the browser.

## Configuration files

| File | Responsibility |
| --- | --- |
| [package.json](../../package.json) | Runtime, npm lifecycle entry points, provider libraries, development tooling and transitive compatibility overrides. |
| [package-lock.json](../../package-lock.json) | Exact dependency resolution. CI installs it with `npm ci --ignore-scripts`. |
| [next.config.ts](../../next.config.ts) | CSP, HSTS, frame and referrer controls, private library and confirmation headers, allowlisted remote images, supported quality values and zero image redirects. CSP adds known local connections only in development and permits the configured Supabase origin. |
| [tsconfig.json](../../tsconfig.json) | Strict no-emit TypeScript, ES2017 target, bundler resolution, React JSX, Next.js generated types and `@/*` path mapping to `src/*`. |
| [eslint.config.mjs](../../eslint.config.mjs) | Next.js core web vitals and TypeScript lint rules. Ignore generated build outputs. |
| [postcss.config.mjs](../../postcss.config.mjs) | Tailwind CSS 4's PostCSS plugin. Theme values live in `globals.css`. |
| [vitest.config.mts](../../vitest.config.mts) | Vitest transform, module alias and test runtime configuration. Separate Node test files use the native test runner. |
| [supabase/config.toml](../../supabase/config.toml) | Local API, database, mail and redirect settings for the disposable Supabase stack. |
| [vercel.json](../../vercel.json) | Next.js, Tokyo Functions (`hnd1`), Git deployment enabled for main, disabled elsewhere, and no Vercel cron. |
| [Quality workflow](../../.github/workflows/quality-checks.yml) | Locked installs, Vitest and Node regression, typegen, type checks, lint, audit and isolated build. |
| [Security workflow](../../.github/workflows/security-regression.yml) | Disposable Supabase, migration and restore, Auth/Storage/RLS and browser regression. |
| [Maintenance workflow](../../.github/workflows/scheduled-maintenance.yml) | Time slots, owner/actor admission, secrets, provider checks, pressure gates, bounded jobs and IGDB evidence. |
| [Keepalive workflow](../../.github/workflows/keep-scheduled-workflows-active.yml) | Prevents inactivity from disabling scheduled workflows under GitHub's rules. |
| [Cloudflare handoff config](../../ops/maintenance-cron/wrangler.toml) | Staged external scheduler template. Enabling actual hosted triggers is a separate decision. |

## Environment by scope

| Names | Scope and requirement | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | Browser/runtime, set per deployed environment | Canonical origin, trusted mutations, OAuth/recovery redirects and metadata. |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser/runtime, required for Auth and public Supabase access | Safe browser project URL and anonymous/publishable-compatible key. RLS still applies. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server secret, required for privileged API, ingestion or server data paths | Privileged Supabase client. Never a browser or public build variable. |
| `SUPABASE_DB_URL`, `DATABASE_URL` | Operator/CI secret for SQL-backed runtime and jobs. The legacy alias is accepted by selected CLI connectors. | Direct or session PostgreSQL access. The backend guide describes target verification. |
| `SUPABASE_AVATAR_BUCKET` | Optional server setting | Defaults to `avatars`. Bucket changes need compatible policies and URL handling. |
| `RAWG_API_KEY` | Server/Actions secret for RAWG-driven features | Metadata, rankings and ingest. Unset when running isolated feature tests unless needed. |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Required as a pair for IGDB | Client-credentials token and IGDB API queries. |
| `STEAM_API_KEY` | Optional server/Actions secret | Keyed Web API enrichment. Storefront and review calls have separate access patterns. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` | Optional. Publishable cloud name and server upload credentials | Image transformation/upload configuration. Only the cloud name belongs in browser config. |
| `CRON_SECRET` | Required for protected HTTP cron and ingest handlers | Server bearer authorization. Native Actions DB scripts authenticate through their own configured access. |
| `ADMIN_EMAILS` | Optional legacy helper | Historical allowlist input. The current admin guard checks a server-verified profile role. |
| `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_BRANCH_URL` | Provider-supplied when available | Environment and known deployment origin context. Analytics and Speed Insights load with Vercel context. |
| `CATALOGUE_CRON_ENABLED`, `CATALOGUE_PLAYER_CRON_ENABLED`, `CATALOGUE_REVIEW_CRON_ENABLED`, `CATALOGUE_CURATED_CRON_ENABLED`, `CATALOGUE_MOBILE_CRON_ENABLED`, `CATALOGUE_UPCOMING_CRON_ENABLED`, `CATALOGUE_FOLLOWUP_CRON_ENABLED`, `CATALOGUE_SITEMAP_CRON_ENABLED` | Workflow variables, separate opt-ins | Master native gate and later job-specific gates. |
| `CATALOGUE_EXTERNAL_CRON_ACTOR_ID`, `CATALOGUE_EXTERNAL_CRON_PLAN`, `CATALOGUE_MANUAL_OPERATOR_IDS` | Restricted workflow configuration | Approved actor, future-slot ownership and manual-operator authorization. |
| `SUPABASE_METRICS_API_KEY`, `SUPABASE_ACCESS_TOKEN`, `CATALOGUE_HOST_PRESSURE_RECEIPT` | Private operations/authorized workflow | Bounded provider readiness and host telemetry. Missing or stale evidence defers gated work. |
| `CATALOGUE_ADAPTIVE_STEAM_ENABLED`, `CATALOGUE_STEAM_BATCH_WRITES_ENABLED`, `CATALOGUE_RECOVERY_PLAYER_ROTATION_WINDOW` | Separate maintenance choices | Adaptive rotation, set-based writes and bounded trial scheduling. |
| `CATALOGUE_INDEXED_NEWEST_ENABLED`, `SITEMAP_SNAPSHOT_ENABLED`, `SITEMAP_BOOTSTRAP_PATHS_SHA256`, `CATALOGUE_IGDB_CURRENT_INVENTORY_ENABLED` | Staged opt-ins, default behavior preserved until reviewed | Indexed Newest, certified sitemap, reviewed bootstrap digest and catalogue-grounded IGDB collection. |
| `CATALOGUE_SOURCE_MUTATION_GUARD`, `CATALOGUE_SOURCE_MUTATION_ORIGIN`, `CATALOGUE_SOURCE_MUTATION_PROOF` and maintenance actor/proof | Staged server/operations environment | Protected precommit bridge for visibility-reducing operations. Configure only against the reviewed origin, authority, bindings and receipts. |
| `VERDICT_CATALOGUE_PROJECTION_DB_URL`, `VERDICT_CATALOGUE_CAMPAIGN_KEY`, `VERDICT_CATALOGUE_ROLLBACK_RECEIPT` | Private capture operator only | Restricted source reader, encryption, approval and reversal proof. |
| `RAWG_TIMEOUT_MS`, `RAWG_MAX_ATTEMPTS`, `RAWG_MAX_CONCURRENCY`, `RAWG_CIRCUIT_FAILURES`, `RAWG_CIRCUIT_COOLDOWN_MS`, `STEAM_REVIEW_LIMIT`, `SCHEDULER_INGEST_CONCURRENCY` | Optional bounded maintenance overrides | Job-specific request limits, timeouts and circuit behavior. Defaults come from the consuming module. |
| `PLAYWRIGHT_MODULE_PATH`, `PLAYWRIGHT_CHROMIUM_CHANNEL` | Disposable browser suites | Installed browser module/channel for the exact CI verification environment. |

Next.js loads its environment files for the app. CLI scripts vary between environment-only, root `.env`, and `.env.local` then `.env`. For repeatable CLI work export only the intended environment variables or use the documented local wrapper. Public env changes affect builds, so confirm both build-time and runtime configuration for a deployment.

## Direct dependency versions

| Direct package | Declared | Locked | Responsibility |
| --- | --- | --- | --- |
| `@supabase/ssr` | `0.9.0` | `0.9.0` | Cookie-aware Supabase Auth clients for Next.js. |
| `@supabase/supabase-js` | `2.119.0` | `2.119.0` | Auth, Data API and Storage requests. |
| `@tanstack/react-query` | `^5.90.21` | `5.107.1` | Client queries, invalidation and account-scoped caches. |
| `@vercel/analytics` | `^1.6.1` | `1.6.1` | Vercel-hosted analytics instrumentation. |
| `@vercel/speed-insights` | `^1.3.1` | `1.3.1` | Vercel performance instrumentation. |
| `cloudinary` | `^2.9.0` | `2.11.0` | Server-side media storage/upload API and transforms. |
| `framer-motion` | `^12.34.4` | `12.43.0` | Interactive motion and reduced-motion handling. |
| `google-play-scraper` | `^10.1.2` | `10.1.4` | Google Play listing enrichment. |
| `input-otp` | `1.4.2` | `1.4.2` | Explicit email-code fields. |
| `lucide-react` | `^0.577.0` | `0.577.0` | Application icons. |
| `next` | `16.4.6` | `16.4.6` | App Router, route handlers, caching, rendering and build. |
| `postgres` | `^3.4.8` | `3.4.9` | Postgres.js SQL connections and scoped queries. |
| `react` | `19.3.1` | `19.3.1` | UI model, state, transitions and components. |
| `react-dom` | `19.3.1` | `19.3.1` | React browser and server renderer. |
| `sharp` | `0.35.5` | `0.35.5` | Image optimization and icon generation. |
| `@tailwindcss/postcss` | `^4` | `4.3.5` | Tailwind CSS build integration. |
| `@types/node` | `^20` | `20.19.43` | Node APIs and host types. |
| `@types/react` | `^19` | `19.3.0` | React declarations. |
| `@types/react-dom` | `^19` | `19.3.0` | React DOM declarations. |
| `@vitejs/plugin-react` | `^6.0.1` | `6.3.0` | React transform integration for test tooling. |
| `dotenv` | `^17.3.1` | `17.4.2` | Optional environment hydration in tooling. |
| `eslint` | `^9` | `9.39.5` | Static application lint. |
| `eslint-config-next` | `16.4.6` | `16.4.6` | Framework and TypeScript lint rules. |
| `tailwindcss` | `^4` | `4.3.5` | Utility styles and shared CSS tokens. |
| `typescript` | `^5` | `5.9.3` | Typechecking and transpilation declarations. |
| `vitest` | `^4.1.0` | `4.1.12` | Unit and component/service regression runner. |

## Additional operational inputs

The public inventory below lists referenced names only. Use their consumer and the relevant workflow/runbook to determine scope before configuring them. Generated runner, development-only and provider-supplied variables appear alongside feature-specific opt-ins.

| Name | Primary source |
| --- | --- |
| `AUTOMATIC_SLOT` | [.github/workflows/scheduled-maintenance.yml](../../.github/workflows/scheduled-maintenance.yml) |
| `BACKFILL_INTERVAL_HOURS` | [scripts/backfill-games.mjs](../../scripts/backfill-games.mjs) |
| `CATALOGUE_BUDGET_JOB` | [scripts/lib/maintenance-provider-budget.mjs](../../scripts/lib/maintenance-provider-budget.mjs) |
| `CATALOGUE_RECOVERY_PLAYER_SLOT` | [scripts/heroku-refresh-trending.mjs](../../scripts/heroku-refresh-trending.mjs) |
| `CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR` | [.github/workflows/scheduled-maintenance.yml](../../.github/workflows/scheduled-maintenance.yml) |
| `CATALOGUE_SOURCE_MUTATION_MAINTENANCE_PROOF` | [.github/workflows/scheduled-maintenance.yml](../../.github/workflows/scheduled-maintenance.yml) |
| `DEBUG_MEDIA` | [scripts/lib/ingest-pipeline.mjs](../../scripts/lib/ingest-pipeline.mjs) |
| `DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED` | [src/lib/services/developers.ts](../../src/lib/services/developers.ts) |
| `DISCOVER_INTERVAL_HOURS` | [scripts/heroku-discover-games.mjs](../../scripts/heroku-discover-games.mjs) |
| `DISCOVERY_PROVIDER` | [scripts/catalogue-discovery-maintenance.mjs](../../scripts/catalogue-discovery-maintenance.mjs), [scripts/heroku-discover-games.mjs](../../scripts/heroku-discover-games.mjs) |
| `DISCOVERY_REFRESH_UPCOMING` | [scripts/heroku-discover-games.mjs](../../scripts/heroku-discover-games.mjs) |
| `GITHUB_EVENT_NAME` | [scripts/heroku-refresh-trending.mjs](../../scripts/heroku-refresh-trending.mjs) |
| `GITHUB_EVENT_PATH` | [ops/maintenance-cron/resolve.mjs](../../ops/maintenance-cron/resolve.mjs) |
| `GITHUB_OUTPUT` | [.github/workflows/scheduled-maintenance.yml](../../.github/workflows/scheduled-maintenance.yml), [ops/maintenance-cron/resolve.mjs](../../ops/maintenance-cron/resolve.mjs) |
| `GITHUB_RUN_ID` | [scripts/check-rawg-availability.mjs](../../scripts/check-rawg-availability.mjs), [scripts/heroku-discover-games.mjs](../../scripts/heroku-discover-games.mjs) |
| `GITHUB_STEP_SUMMARY` | [.github/workflows/scheduled-maintenance.yml](../../.github/workflows/scheduled-maintenance.yml), [ops/maintenance-cron/resolve.mjs](../../ops/maintenance-cron/resolve.mjs) |
| `JOB` | [scripts/check-maintenance-config.mjs](../../scripts/check-maintenance-config.mjs) |
| `LOCAL_IGDB_FIXTURE` | [scripts/test-local-igdb-fallback.mjs](../../scripts/test-local-igdb-fallback.mjs) |
| `LOCAL_PROVIDER_STATUS` | [scripts/test-local-maintenance.mjs](../../scripts/test-local-maintenance.mjs) |
| `MOBILE_BACKFILL_INTERVAL_HOURS` | [scripts/backfill-mobile-listings.mjs](../../scripts/backfill-mobile-listings.mjs) |
| `NODE_ENV` | [scripts/test-local-email-flows.mjs](../../scripts/test-local-email-flows.mjs) |
| `RE_ENRICH_INTERVAL_HOURS` | [scripts/heroku-re-enrich.mjs](../../scripts/heroku-re-enrich.mjs) |
| `REFINEMENT_BASE` | [scripts/test-refinement-public.mjs](../../scripts/test-refinement-public.mjs) |
| `REFINEMENT_OUTPUT` | [scripts/test-refinement-public.mjs](../../scripts/test-refinement-public.mjs) |
| `SCHEDULER_DB_CLOSE_TIMEOUT_SECONDS` | [scripts/lib/db-connect.mjs](../../scripts/lib/db-connect.mjs) |
| `SCHEDULER_DB_CONNECT_TIMEOUT_SECONDS` | [scripts/lib/db-connect.mjs](../../scripts/lib/db-connect.mjs) |
| `SCHEDULER_DB_IDLE_TIMEOUT_SECONDS` | [scripts/lib/db-connect.mjs](../../scripts/lib/db-connect.mjs) |
| `SCHEDULER_DB_MAX_CONNECTIONS` | [scripts/lib/db-connect.mjs](../../scripts/lib/db-connect.mjs) |
| `TRENDING_INTERVAL_HOURS` | [scripts/heroku-refresh-trending.mjs](../../scripts/heroku-refresh-trending.mjs) |
| `VERDICT_LOCAL_VERIFY` | [scripts/heroku-discover-games.mjs](../../scripts/heroku-discover-games.mjs), [scripts/lib/db-connect.mjs](../../scripts/lib/db-connect.mjs) |
| `VERDICT_REHEARSAL_PGPASS_FILE` | [ops/catalogue/publication/prepare-tokyo-destination.mjs](../../ops/catalogue/publication/prepare-tokyo-destination.mjs) |
| `VERDICT_REHEARSAL_PSQL` | [ops/catalogue/publication/prepare-tokyo-destination.mjs](../../ops/catalogue/publication/prepare-tokyo-destination.mjs) |
| `WORKFLOW_IMMORTALITY_TOKEN` | [.github/workflows/keep-scheduled-workflows-active.yml](../../.github/workflows/keep-scheduled-workflows-active.yml) |
