# Scripts, jobs and verification

[Technical reference](../../DOCUMENTATION.md) · [Backend setup](../../BACKEND_SETUP.md) · [Configuration](configuration.md)

## Running commands safely

Run app lifecycle commands and verification from the checkout root. `npm test` runs Vitest. CI additionally runs focused Node suites, TypeScript, ESLint, npm audit and the isolated production build. The security workflow starts a disposable local Supabase and verifies schema replay, backup/restore, RLS, actual browser login, Auth, maintenance and provider failover. [Local development](../development/local.md) · [Quality workflow](../../.github/workflows/quality-checks.yml) · [Security workflow](../../.github/workflows/security-regression.yml)

SQL-based commands consume the scoped database configuration. Use the correct role and target, prepare checksum-verified backup and rollback where required, preview a meaningful sample, and retain output privately. An environment block, skipped run or failed provider budget is an auditable outcome. The first-party `heroku-` names survive as CLI compatibility names for native GitHub Actions.

## Main entry points

| Script | Inputs, outputs and safeguards |
| --- | --- |
| [apply-schema](../../scripts/apply-schema.mjs) | Approved fresh SQL target from the supported environment. Reads the ordered migrations, applies them sequentially, reports base tables. No tracking ledger or populated-database replay guarantee. |
| [import-games-from-file](../../scripts/import-games-from-file.mjs) | Accepts `--file`, `--limit`, `--start-at`, `--checkpoint`, `--failures-file`, `--delay-ms`, `--retry-count`, `--dry-run`, `--force-refresh` and `--no-resume`. Checks source identity before writing, persists checkpoint and failure receipts, and uses a bounded job lock. |
| [heroku-discover-games](../../scripts/heroku-discover-games.mjs) | Standard, `--essential` or `--deep` candidate discovery with configured providers. Admission, provider quotas, leases and deduplication limit ingest. Produces maintenance counters and snapshots as enabled. |
| [heroku-refresh-trending](../../scripts/heroku-refresh-trending.mjs) | Standard refresh or `--players-only`. Reads screened Steam cohorts and observations. Selects Trending and preserves cursor/lease rules. Set-based writes and adaptive limits have separate gates. |
| [heroku-re-enrich](../../scripts/heroku-re-enrich.mjs) | `--limit` scopes stale catalogue refresh. Uses provider/DB checks and updates only reviewed fields. Maintains outcome counters. |
| [catalogue-discovery-maintenance](../../scripts/catalogue-discovery-maintenance.mjs) | `upcoming`, `popular`, or `deep` bounded workflows. Updates compatible snapshots or processes selected provider candidates with job gates. |
| [seed-curated-lists](../../scripts/seed-curated-lists.mjs) | System-managed editorial publication. Validates UUID/title qualification and placement scope. User lists remain outside the write plan. |
| [backfill-games](../../scripts/backfill-games.mjs) | Bounded `--limit` and `--pages` under the historical discovery workflow. Resumes progress and reports provider outcomes. |
| [backfill-mobile-listings](../../scripts/backfill-mobile-listings.mjs) | `--android-only` or `--ios-only` with a bounded limit. Validates app IDs and store evidence before publication. |
| [refresh-steam-reviews](../../scripts/refresh-steam-reviews.mjs) | Cached English Steam review refresh with a due-state cursor, bounded request and insert volume, and provider error handling. |
| [refresh-sitemap](../../scripts/refresh-sitemap.mjs) | Staged durable XML refresh under a source revision, independent bootstrap inventory digest, visibility and bounded checkpoint. The native workflow branch is separately gated. |
| [with-local-supabase](../../scripts/with-local-supabase.mjs) | Reads the loopback CLI stack and runs named build/start/security/maintenance/browser/auth commands. It refuses non-loopback service targets. |
| [test-migration-replay](../../scripts/test-migration-replay.mjs) | Local Docker only. Replays app migrations onto managed-schema baseline in separate synthetic databases, verifies key privacy/rank behavior and restores an independent dump. |
| [build-isolated](../../scripts/build-isolated.mjs) | Runs the production build with isolated verification config. Artifact is for verification only. |

## Operations directories

| Directory | Purpose |
| --- | --- |
| [ops/catalogue/publication](../../ops/catalogue/publication) | Bounded source admission, initial/paced capture, dirty-range reads, public projection and reconciliation, artifact builders, activation receipts, staged sitemap and recovery commands. |
| [ops/catalogue/database](../../ops/catalogue/database) | D1 projections, archive input/index builder, source mutation and visibility support. |
| [ops/catalogue/edge](../../ops/catalogue/edge) | Worker-first request handling, prepared response packs and read-admission binding. |
| [ops/catalogue/transactions](../../ops/catalogue/transactions) | Staged private handling, mutation authorization, withdrawal coordination, reserve/settle and source guard SQL. |
| [ops/maintenance-cron](../../ops/maintenance-cron) | Disabled external scheduler, future plan, slot resolver, actor/ownership/audit checks and tests. |
| [ops/igdb-evidence](../../ops/igdb-evidence) | Exact-ID evidence collector, admitted target JSON and verification. Current generation publication is separate. |

## Complete tracked script catalogue

Flags below are recorded from direct argument declarations where present. Modules can also receive options from their parent CLI. Shared helpers and test files are listed for navigation.

| File | Type | Responsibility | Literal flags |
| --- | --- | --- | --- |
| [`apply-local-security.mjs`](../../scripts/apply-local-security.mjs) | Operator or scheduled entry | Apply or verify the reviewed security migration in a local Supabase fixture under loopback constraints. | See named inputs above or call site |
| [`apply-reviewed-catalogue-mutation.mjs`](../../scripts/apply-reviewed-catalogue-mutation.mjs) | Operator or scheduled entry | Stage and apply a separately reviewed guarded mutation with exact source identity and verified receipt. | `--apply` |
| [`apply-schema.mjs`](../../scripts/apply-schema.mjs) | Operator or scheduled entry | Apply ordered SQL to an approved fresh schema target. | See named inputs above or call site |
| [`backfill-explore-classification.mjs`](../../scripts/backfill-explore-classification.mjs) | Operator or scheduled entry | Backfill null-derived fields without changing source values or freshness timestamps. | `--hosted-approved`, `--sql-sha`, `--database`, `--evidence-path` |
| [`backfill-explore-inputs.mjs`](../../scripts/backfill-explore-inputs.mjs) | Operator or scheduled entry | Populate the compact Explore inputs with bounded blocks for later readiness. | `--hosted-approved`, `--local-docker`, `--sql-sha`, `--database`, `--format`, `--evidence-path` |
| [`backfill-games.mjs`](../../scripts/backfill-games.mjs) | Operator or scheduled entry | Incremental historical game discovery and ingest with a durable cursor. | See named inputs above or call site |
| [`backfill-mobile-listings.mjs`](../../scripts/backfill-mobile-listings.mjs) | Operator or scheduled entry | Populate bounded Android or iOS match evidence. | `--android-only`, `--ios-only`, `--dry-run`, `--limit` |
| [`build-isolated.mjs`](../../scripts/build-isolated.mjs) | Operator or scheduled entry | Launch a production build with isolated environment settings. | See named inputs above or call site |
| [`catalogue-discovery-maintenance.mjs`](../../scripts/catalogue-discovery-maintenance.mjs) | Operator or scheduled entry | Run bounded upcoming, popular or deep maintenance. | See named inputs above or call site |
| [`check-maintenance-config.mjs`](../../scripts/check-maintenance-config.mjs) | Operator or scheduled entry | Fail before execution when the selected job lacks required runtime credentials. | See named inputs above or call site |
| [`check-maintenance-pressure.mjs`](../../scripts/check-maintenance-pressure.mjs) | Operator or scheduled entry | Evaluate the reviewed host windows and current provider/SQL admission. | See named inputs above or call site |
| [`check-rawg-availability.mjs`](../../scripts/check-rawg-availability.mjs) | Operator or scheduled entry | Classify provider availability before bounded scheduled calls. | See named inputs above or call site |
| [`finalize-explore-inputs.mjs`](../../scripts/finalize-explore-inputs.mjs) | Operator or scheduled entry | Verify compact projection parity and finalize readiness for an explicitly approved target. | `--publish-approved`, `--hosted-readonly`, `--hosted-approved`, `--local-docker`, `--sql-sha`, `--database`, `--format`, `--evidence-path` |
| [`generate-icons.mjs`](../../scripts/generate-icons.mjs) | Operator or scheduled entry | Generate repository icon derivatives from the project's artwork. | See named inputs above or call site |
| [`heroku-discover-games.mjs`](../../scripts/heroku-discover-games.mjs) | Operator or scheduled entry | Run standard, essential or deep discovery under native workflow rules. | `--deep`, `--essential` |
| [`heroku-re-enrich.mjs`](../../scripts/heroku-re-enrich.mjs) | Operator or scheduled entry | Refresh bounded stale catalogue entries. | `--limit` |
| [`heroku-refresh-trending.mjs`](../../scripts/heroku-refresh-trending.mjs) | Operator or scheduled entry | Refresh player observations or full Trending candidates. | `--players-only` |
| [`import-games-from-file.mjs`](../../scripts/import-games-from-file.mjs) | Operator or scheduled entry | Import a vetted title file with canonical identity prechecks and resumable receipts. | See named inputs above or call site |
| [`lib/artwork-quality.mjs`](../../scripts/lib/artwork-quality.mjs) | Shared implementation | Choose acceptable provider art and reject low-confidence or malformed images. | See named inputs above or call site |
| [`lib/artwork-quality.test.mjs`](../../scripts/lib/artwork-quality.test.mjs) | Node regression fixture | Verify representative artwork validation and fallbacks. | See named inputs above or call site |
| [`lib/curated-publisher.mjs`](../../scripts/lib/curated-publisher.mjs) | Shared implementation | Validate and apply system-managed list placement plans. | See named inputs above or call site |
| [`lib/db-connect.mjs`](../../scripts/lib/db-connect.mjs) | Shared implementation | Open bounded Postgres connections and load the scoped DB environment. | See named inputs above or call site |
| [`lib/discovery-snapshot.mjs`](../../scripts/lib/discovery-snapshot.mjs) | Shared implementation | Build and validate provider-backed discovery snapshots. | See named inputs above or call site |
| [`lib/essential-discovery.mjs`](../../scripts/lib/essential-discovery.mjs) | Shared implementation | Choose minimal independent discovery work during provider degradation. | See named inputs above or call site |
| [`lib/explore-input-fields.mjs`](../../scripts/lib/explore-input-fields.mjs) | Shared implementation | Share canonical compact Explore fields and projection checks. | See named inputs above or call site |
| [`lib/guarded-catalogue-write.mjs`](../../scripts/lib/guarded-catalogue-write.mjs) | Shared implementation | Preserve direct writes and pivot withdrawal-required commands to the approved coordinator. | See named inputs above or call site |
| [`lib/igdb-fallback.mjs`](../../scripts/lib/igdb-fallback.mjs) | Shared implementation | Resolve candidate IGDB evidence when RAWG cannot serve the job. | See named inputs above or call site |
| [`lib/ingest-pipeline.mjs`](../../scripts/lib/ingest-pipeline.mjs) | Shared implementation | Normalize, validate, enrich and persist canonical game records for CLI jobs. | See named inputs above or call site |
| [`lib/maintenance-config.mjs`](../../scripts/lib/maintenance-config.mjs) | Shared implementation | Define credentials and job capability requirements. | See named inputs above or call site |
| [`lib/maintenance-due.mjs`](../../scripts/lib/maintenance-due.mjs) | Shared implementation | Calculate bounded per-item schedules and durable due state. | See named inputs above or call site |
| [`lib/maintenance-pressure.test.mjs`](../../scripts/lib/maintenance-pressure.test.mjs) | Node regression fixture | Verify pressure evidence, deferral and fallback paths. | See named inputs above or call site |
| [`lib/maintenance-provider-budget.mjs`](../../scripts/lib/maintenance-provider-budget.mjs) | Shared implementation | Track job/provider reservations and bounded outcomes. | See named inputs above or call site |
| [`lib/rawg-client.mjs`](../../scripts/lib/rawg-client.mjs) | Shared implementation | Implement timeout, concurrency, retry and circuit limits. | See named inputs above or call site |
| [`lib/replay-steam-rotation.mjs`](../../scripts/lib/replay-steam-rotation.mjs) | Shared implementation | Evaluate the Steam rotation policy against saved evidence. | See named inputs above or call site |
| [`lib/scheduler-logger.mjs`](../../scripts/lib/scheduler-logger.mjs) | Shared implementation | Record runs, locks, skips, counts and cleanups. | See named inputs above or call site |
| [`lib/sitemap-refresh.integration.mjs`](../../scripts/lib/sitemap-refresh.integration.mjs) | Shared implementation | Qualify incremental sitemap behavior against disposable PostgreSQL. | See named inputs above or call site |
| [`lib/sitemap-refresh.mjs`](../../scripts/lib/sitemap-refresh.mjs) | Shared implementation | Read bounded source revisions and maintain independent sitemap checkpoints. | See named inputs above or call site |
| [`lib/steam-player-batch.mjs`](../../scripts/lib/steam-player-batch.mjs) | Shared implementation | Plan bounded and idempotent player observation/current-row updates. | See named inputs above or call site |
| [`lib/steam-player-batch.test.mjs`](../../scripts/lib/steam-player-batch.test.mjs) | Node regression fixture | Verify rotation, freshness and batch item handling. | See named inputs above or call site |
| [`lib/steam-player-groups.mjs`](../../scripts/lib/steam-player-groups.mjs) | Shared implementation | Allocate limited scheduled Steam efforts across candidate cohorts. | See named inputs above or call site |
| [`lib/supabase-host-metrics.mjs`](../../scripts/lib/supabase-host-metrics.mjs) | Shared implementation | Normalize source clocks and host counters for safe admission. | See named inputs above or call site |
| [`lib/verification-env.mjs`](../../scripts/lib/verification-env.mjs) | Shared implementation | Construct a sanitized environment for disposable tests. | See named inputs above or call site |
| [`local-catalogue-benchmark-fixtures.mjs`](../../scripts/local-catalogue-benchmark-fixtures.mjs) | Operator or scheduled entry | Build representative synthetic catalogue inputs for measurement. | See named inputs above or call site |
| [`maintenance-health.mjs`](../../scripts/maintenance-health.mjs) | Operator or scheduled entry | Report scheduler and catalogue state and age for bounded operations. | See named inputs above or call site |
| [`measure-catalogue-plans.mjs`](../../scripts/measure-catalogue-plans.mjs) | Measurement | Measure query plans and rows on the reviewed fixture. | See named inputs above or call site |
| [`measure-compact-catalogue.mjs`](../../scripts/measure-compact-catalogue.mjs) | Measurement | Compare candidate and compact SQL projection behavior. | See named inputs above or call site |
| [`measure-hosted-catalogue.mjs`](../../scripts/measure-hosted-catalogue.mjs) | Measurement | Measure a specifically authorized hosted catalogue cohort. | See named inputs above or call site |
| [`measure-igdb-fallback.mjs`](../../scripts/measure-igdb-fallback.mjs) | Measurement | Evaluate bounded downstream provider fallback behavior. | See named inputs above or call site |
| [`measure-list-plans.mjs`](../../scripts/measure-list-plans.mjs) | Measurement | Measure public, owned and system list projection plans. | See named inputs above or call site |
| [`measure-refinement-baseline.mjs`](../../scripts/measure-refinement-baseline.mjs) | Measurement | Capture repeatable baseline behavior for affected product paths. | `--screens-only` |
| [`measure-targeted-catalogue.mjs`](../../scripts/measure-targeted-catalogue.mjs) | Measurement | Measure the selected catalogue routes with bounded requests. | See named inputs above or call site |
| [`plan-editorial-memberships.mjs`](../../scripts/plan-editorial-memberships.mjs) | Operator or scheduled entry | Create a canonical placement plan and detect unresolved identities. | See named inputs above or call site |
| [`prepare-auth-emails.mjs`](../../scripts/prepare-auth-emails.mjs) | Operator or scheduled entry | Prepare and inspect explicit code-flow email templates. | See named inputs above or call site |
| [`prepare-catalogue-performance-fixture.mjs`](../../scripts/prepare-catalogue-performance-fixture.mjs) | Operator or scheduled entry | Synthesize an approved fixture for performance exercises. | `--format` |
| [`prepare-hosted-auth-proposal.mjs`](../../scripts/prepare-hosted-auth-proposal.mjs) | Operator or scheduled entry | Prepare an Auth change proposal for review from scoped settings. | See named inputs above or call site |
| [`publish-community-ranking-snapshots.mjs`](../../scripts/publish-community-ranking-snapshots.mjs) | Operator or scheduled entry | Publish reviewed ranking-only projections under the bounded operation. | `--approved-worker-sha256`, `--publish-approved` |
| [`publish-developer-directory.mjs`](../../scripts/publish-developer-directory.mjs) | Operator or scheduled entry | Prepare and verify developer alias/directory publication under its own gate. | `--publish` |
| [`refresh-public-safety.mjs`](../../scripts/refresh-public-safety.mjs) | Operator or scheduled entry | Apply reviewed changed-only derived safety refresh without editing source fields. | `--hosted`, `--approved-sql-sha256`, `--database`, `--evidence-path` |
| [`refresh-sitemap.mjs`](../../scripts/refresh-sitemap.mjs) | Operator or scheduled entry | Advance the separately gated durable sitemap writer. | See named inputs above or call site |
| [`refresh-steam-reviews.mjs`](../../scripts/refresh-steam-reviews.mjs) | Operator or scheduled entry | Refresh due English review excerpts without request-path provider fetching. | `--limit` |
| [`research-agent-guidance.mjs`](../../scripts/research-agent-guidance.mjs) | Operator or scheduled entry | Collect documentation and tool references in the scoped research workflow. | See named inputs above or call site |
| [`research-refinement-browser.mjs`](../../scripts/research-refinement-browser.mjs) | Operator or scheduled entry | Capture scoped browser and product refinement observations. | See named inputs above or call site |
| [`seed-curated-lists.mjs`](../../scripts/seed-curated-lists.mjs) | Operator or scheduled entry | Create or reconcile reviewed system-managed lists and placements. | `--preview` |
| [`test-explore-inputs.mjs`](../../scripts/test-explore-inputs.mjs) | Disposable verification | Check compact projection invariants and source/derived consistency in isolation. | `--format`, `--database`, `--hosted-readonly`, `--publish-approved`, `--hosted-approved`, `--sql-sha`, `--local-docker` |
| [`test-local-auth-browser.mjs`](../../scripts/test-local-auth-browser.mjs) | Disposable verification | Exercise browser sign-in and account/role isolation on local services. | See named inputs above or call site |
| [`test-local-auth-policy.mjs`](../../scripts/test-local-auth-policy.mjs) | Disposable verification | Check local password provider and account acceptance behavior. | See named inputs above or call site |
| [`test-local-email-flows.mjs`](../../scripts/test-local-email-flows.mjs) | Disposable verification | Exercise signup, confirmation, password recovery, token use and cross-tab sessions. | See named inputs above or call site |
| [`test-local-igdb-fallback.mjs`](../../scripts/test-local-igdb-fallback.mjs) | Disposable verification | Verify fallback metadata discovery using fixture providers. | `--provider`, `--import` |
| [`test-local-maintenance.mjs`](../../scripts/test-local-maintenance.mjs) | Disposable verification | Verify local deferrals and provider failure behaviors. | `--import` |
| [`test-local-refinement.mjs`](../../scripts/test-local-refinement.mjs) | Disposable verification | Check refined catalogue, privacy and account flows with fixtures. | See named inputs above or call site |
| [`test-local-security.mjs`](../../scripts/test-local-security.mjs) | Disposable verification | Check Data API, RLS, Auth, Storage and mutation boundaries locally. | See named inputs above or call site |
| [`test-local-ux-browser.mjs`](../../scripts/test-local-ux-browser.mjs) | Disposable verification | Check viewport, keyboard, theme and reduced-motion paths. | `--supplemental` |
| [`test-migration-replay.mjs`](../../scripts/test-migration-replay.mjs) | Disposable verification | Replay reviewed migrations and restore a synthetic backup in isolated local databases. | `--format`, `--schema-only`, `--no-owner`, `--no-privileges`, `--database`, `--exit-on-error` |
| [`test-refinement-public.mjs`](../../scripts/test-refinement-public.mjs) | Disposable verification | Exercise representative public behavior and caching. | `--api-only` |
| [`with-local-supabase.mjs`](../../scripts/with-local-supabase.mjs) | Operator or scheduled entry | Supply local-only service configuration to named tests and build/start tasks. | `--hostname`, `--port` |
