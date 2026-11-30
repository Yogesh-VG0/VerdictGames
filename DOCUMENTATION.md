# Verdict Games technical reference

Verdict Games is a game-discovery and collection app. Players can browse releases, compare titles using ratings and platform data, and manage their own games and reviews. Maintainers can curate catalogue entries, editorial content and publication rules. The design prioritizes canonical game identity, attributable data, responsive discovery, private account boundaries and a strict **$0/month infrastructure service objective**.

- [Complete reference map](#complete-reference-map)
- [Production status](#production-status)
- [Architecture and request handling](#architecture-and-request-handling)
- [Product and API reference](#product-and-api-reference)
- [Technology stack](#technology-stack)
- [Data model and publication](#data-model-and-publication)
- [Security and recovery](#security-and-recovery)
- [Deployment and maintenance](#deployment-and-maintenance)
- [Development and QA](#development-and-qa)
- [Engineering improvements](#engineering-improvements)
- [Decision history and archives](#decision-history-and-archives)

## Complete reference map

| Task | Authoritative reference |
| --- | --- |
| Install, seed, migrate or deploy the backend | [Backend setup](BACKEND_SETUP.md) · [Local verification](docs/development/local.md) |
| Check an endpoint, method or payload | [API contracts](docs/reference/api.md) |
| Find a table, column, constraint, index, function, trigger, RLS policy or migration | [Database dictionary](docs/reference/database-tables.md) · [Database behavior](docs/reference/database-behavior.md) · [Staged edge storage](docs/reference/edge-storage.md) |
| Understand provider identity and enrichment | [Providers and ingestion](docs/reference/providers.md) |
| Reproduce a Verdict score or explain an unrated title | [Scoring formulas and examples](docs/reference/scoring.md) |
| Find pages, components, CSS tokens, React Query and model fields | [Application, UI and models](docs/reference/application.md) |
| Trace service functions or utility exports | [Services and utilities](docs/reference/modules.md) |
| Identify a dependency version, environment variable or job command | [Configuration and dependencies](docs/reference/configuration.md) · [Scripts and verification](docs/reference/scripts.md) |
| Understand development phases or why a design changed | [Development history](docs/architecture/history.md) · [Architecture decisions](docs/architecture/decisions.md) |
| Collect or check benchmark evidence | [Engineering evidence](docs/performance/evidence.md) · [Earlier measurements](docs/performance/historical-measurements.md) |
| Verify reference completeness | [Coverage audit](docs/reference/coverage.md) |

## Production status

**Verified 30 November 2026 (IST).** GitHub `main` and the latest READY Vercel production deployment agreed at `a36149bc`. The apex redirected to the canonical hostname. Read-only probes observed the homepage and sitemap at HTTP 200, anonymous session lookup at 401, and both GX news feeds on their Data Cache path. Hosted state is time-bound. [Production commit](https://github.com/Yogesh-VG0/VerdictGames/commit/a36149bc6e3bf62773874719ee80c53e146e1d97) · [PR #62](https://github.com/Yogesh-VG0/VerdictGames/pull/62) · [Probe results](docs/performance/evidence.md#production-observations)

| Component | Status | Verification boundary |
| --- | --- | --- |
| Vercel app and CDN | **Live** | [WWW](https://www.verdict.games/) is canonical. Both production aliases resolve to the READY deployment above. `hnd1` (Tokyo) is the repository's Vercel Functions region. |
| GitHub CI and native maintenance | **Live** | Required PR jobs are `check` and `security-regression`. Recent native scheduled runs include successes and skips. Cadence and per-job execution depend on workflow gates. [Actions](https://github.com/Yogesh-VG0/VerdictGames/actions) |
| Supabase Auth and PostgreSQL | **Live, resource-constrained** | The active project region is `ap-northeast-1` (Tokyo). Incumbent identity, private writes and the catalogue source remain in Supabase. The most recent reviewed pressure evidence does not certify headroom for intensive production work. |
| Cloudflare Workers, Static Assets, D1 and Durable Objects | **Tested in isolation** | Hosted rehearsals exercised archived public data, request admission and selected routes. Production domain traffic still uses Vercel. Current D1 generation certification and scheduled writer ownership are unverified. |
| Source guard, dirty capture and PR #60 outbox batching | **Implemented but inactive** | Reviewed code and isolated PostgreSQL qualification exist. The campaign staging receipt shows production guard installation and capture were unarmed. Later supervisor observations still reported waiting for readiness and arming. [PR #57](https://github.com/Yogesh-VG0/VerdictGames/pull/57) · [PR #60](https://github.com/Yogesh-VG0/VerdictGames/pull/60) |
| Windows catalogue supervisor | **Staged, waiting** | Registered task returned exit code 0 during its waiting cycle. The staging receipt required interactive sign-in and has no reboot test. A successful waiting cycle establishes task execution only. |
| Public sitemap | **Live** | The incumbent serves the public XML on Vercel. The independent, certified durable reader and writer remain **implemented but inactive** pending source installation, inventory parity and publication acceptance. [PR #29](https://github.com/Yogesh-VG0/VerdictGames/pull/29) |
| GX news routes | **Live** | The feed and popular routes use separate Next Data Cache keys. Successful fills refresh the durable PostgreSQL outage copy. This offload is scoped to those news routes. [PR #61](https://github.com/Yogesh-VG0/VerdictGames/pull/61) · [PR #62](https://github.com/Yogesh-VG0/VerdictGames/pull/62) |
| IGDB and curated publication | **Mixed** | IGDB is integrated into normal enrichment. A bounded read-only evidence job is wired to an existing weekly slot. The current-certified-inventory flag was absent from repository variables. Curated validation is implemented. Current-generation IGDB, calendar and curated publication remain gated. [PR #45](https://github.com/Yogesh-VG0/VerdictGames/pull/45) · [PR #58](https://github.com/Yogesh-VG0/VerdictGames/pull/58) |
| External scheduler and R2 | **Inactive / retired from the design** | The Worker scheduler handoff is dormant. R2 serving trials were superseded by the Static Assets/D1 design. Billing closure is a separate provider-side record. |

## Architecture and request handling

See the [architecture and sequence diagrams](docs/architecture/flows.md) for the live request path, target topology, release pipeline, authentication, publication, maintenance and recovery.

### Incumbent application

Next.js App Router serves pages, metadata, server components and route handlers on Vercel. The shared UI supplies navigation, artwork, scores and reduced-motion behavior. Client components handle interactions such as facets, comparisons, library editing and theme switching. They request data through route handlers or the client-side Supabase Auth layer as appropriate. [Routes](src/app) · [UI components](src/components) · [App configuration](next.config.ts)

- **Homepage and rankings.** Independent cached rails and bounded reads let successful sections render during optional-source outages. Search and Explore separate candidate selection, ranking and page-card hydration. Stable cache keys include the inputs that alter a cohort. Trending uses time-sensitive activity evidence and short cache key windows. [Catalogue cache](src/lib/db/cached-catalogue.ts) · [Discovery ranking](src/lib/services/catalogue-discovery-ranking.ts)
- **Public details.** Game and developer services serve bounded public projections through shared data caches and coalesce identical in-flight work within a process. Game detail shares data between app and API consumers. Anonymous responses can use public CDN directives where the handler permits them. Interactive account reads stay on private routes. [Game detail](src/lib/services/game-detail.ts) · [Developer reads](src/lib/services/developers.ts)
- **Rendering and caching.** Caching is per surface. App Router static rendering, regeneration, runtime data caching and CDN freshness have different lifecycles. The sitemap route waits for a request before reading the catalogue. The incumbent successful sitemap response sets a six-hour shared freshness window with a 24-hour stale window. The staged certified reader uses `no-store`. The homepage itself returned private/no-store in the signed-out probe. [Sitemap handler](src/app/sitemap.xml/route.ts) · [Sitemap service](src/lib/services/sitemap.ts)
- **GX news.** Each public feed has a one-hour Data Cache refresh policy and accepts a cached success younger than two hours. A successful nonempty fill gives the bounded, best-effort outage-copy writer a chance to refresh the corresponding PostgreSQL record. Warm Data Cache hits skip that write. If the provider or Data Cache fails, the durable recovery path may serve retained content. Empty upstream replies cannot overwrite a valid backup. [GX news cache](src/lib/external/gx-news-cache.ts)
- **Failure behavior.** A confirmed missing entity and an exhausted dependency budget have different outcomes. Public handlers sanitize dependency errors, return retryable responses where applicable, and withhold cache headers that could preserve an error as an empty success. The homepage can render partial results. Mutation and publication gates fail closed where traffic, authority or visibility evidence is missing. [Public games API](src/app/api/games) · [Request checks](src/lib/security/request.ts)

### Target public catalogue

The selected target keeps Vercel and Supabase as the incumbent for sign-in, private writes, unsupported public requests, and controlled fallback. A Worker checks normalized routes, the certified generation and the withdrawal ledger before serving prepared assets or a supported D1 response. Static HTML and pre-serialized API pages bound runtime work. D1 stores public projections, aliases, ranking inputs and generation metadata. A Durable Object coordinates admission and budgets. Dynamic requests that lack sufficient hosted CPU headroom remain on the incumbent. [Worker](ops/catalogue/edge/hybrid-catalogue-worker.mjs) · [D1](ops/catalogue/database/catalogue-d1.mjs) · [Admission](ops/catalogue/edge/read-admission-object.mjs)

## Product and API reference

| Surface | Behavior and scope |
| --- | --- |
| [Home](src/app/page.tsx) | Signal navigation and game artwork. Featured titles, discovery rails, new releases, upcoming games, most anticipated titles, top-rated and trending selections. Availability and score confidence depend on source evidence. |
| [Explore and Browse](src/app/explore) · [Search](src/app/search) | Browse is the catalogue view inside Explore. Search supports title, studio and alias discovery. Filters and sorts use route query state and shared ranking and hydration logic. Newest, Recently Added, Trending and score-based views represent distinct cohorts. |
| [Game detail](src/app/game) · [Developer and publisher hubs](src/app/developers) | Canonical title identity, verified artwork and provider links, platform and release metadata, score evidence, player history, reviews and related games. Studio hubs share the developer route and can include developer and publisher credits. |
| [Related Games API](src/app/api/games) · [Compare](src/app/compare) | Related Games ranks bounded candidate pools and excludes the target. Compare loads selected games for side-by-side catalogue, rating, platform and release data. |
| [Library](src/app/library) · [Profiles](src/app/profile) · [Settings](src/app/settings) | Authenticated users can organize their collection, track play status and hours, and manage profile and privacy settings. Public profile and collection projections honor visibility rules. |
| [Reviews](src/app/reviews) · [Lists](src/app/lists) | Community reviews, votes and comments, editorial reviews and system-managed curated lists. Automated list updates preserve placement rules and are separately gated. |
| [Calendar](src/app/calendar) · [News](src/app/news) · [Deals](src/app/deals) · [Free to Play](src/app/free-to-play) | Date-based discovery, relevant gaming coverage, store offers, and free-to-play or subscription discovery, depending on verified provider data. Calendar can recover from a valid published month snapshot. |
| [Admin](src/app/admin) · [Admin API](src/app/api/admin) | Role-restricted views and actions for catalogue edits, ingestion, reviews and moderation, featured placements, users, provider usage, editorial content, and maintenance visibility. |
| [SEO](src/lib/seo) | Canonicals, structured metadata, robots and sitemap. Canonical URLs and sitemap submission are discovery evidence. Indexing is verified per URL. |
| [Accessibility and themes](src/app/layout.tsx) | Light and dark modes, responsive cards and rails, keyboard and focus behavior, form labels, and reduced-motion support. CI tests representative flows. There is no project-wide conformance claim. |

The API reference inventories 72 JSON/API route files and all explicit handlers, plus the sitemap route. It records method, input, output, authorization, status, and cache behavior. Public route handlers cover catalogue search, comparison, game subresources, developers, rankings, calendars, lists, editorial content and GX surfaces. Authenticated handlers cover session state, library, settings, follows and review mutations. Server-only actions use separate admin, ingest and scheduled-job authorization. Read the handler for its parameters, status, cache policy and scope before adding a caller. [API source](src/app/api)

## Technology stack

| Technology | Responsibility and design rationale | Deployment or trade-off |
| --- | --- | --- |
| Next.js 16, React 19, TypeScript, Node.js 24 | Server-rendered SEO surfaces, colocated API handlers and shared typed product logic. | Live on Vercel. Rendering, caching and build budgets are measured by route. |
| Tailwind CSS 4, Framer Motion, Lucide, TanStack Query | Theme-aware layout, motion, icons and client data state. | Live. Motion and dense layouts have keyboard, viewport and reduced-motion coverage for sampled routes. |
| Vercel CDN, Functions and Data Cache | Git-linked delivery, public cache and runtime coalescing of durable provider data. | Live on Hobby. ISR, compute, transfer and build usage are separate quotas. |
| Supabase Auth, Storage and PostgreSQL, Supabase JS/SSR and Postgres.js | Identity, cookies, account data, authorization, transactional catalogue, avatars and server-side SQL. | Live. PostgreSQL remains the source of truth. Free Nano resource pressure limits intensive work. |
| Cloudflare Workers, D1, Durable Objects and Static Assets | Thin guarded edge serving, portable public projections, quota coordination and prepared documents. | Staged or rehearsed. Cold dynamic CPU, account-wide metering and certified current data gate deployment. |
| GitHub Actions, Dependabot, Vitest, ESLint, Playwright and Supabase CLI | Quality, dependency maintenance, unit tests, migration replay, browser and identity regression, and scheduled operations. | GitHub jobs live. Security/restore verification uses disposable local services and synthetic data. |
| Cloudinary and Sharp | Admin upload transformation and bounded image optimization. | The code supports these services where configured. External artwork remains provider-attributed. |
| IGDB via Twitch, RAWG and Steam | Catalogue identity and metadata, release evidence, artwork, reviews, requirements and player observations. | Coverage is per title and storefront. Steam identity and observations remain separate from ratings and calculated play time. |
| GX Corner, mobile stores and other supplemental sources | News, offers, calendar, and mobile store verification. | Source-specific cache and failure policies apply. A missing or ambiguous match remains missing. |

OpenNext, R2, Neon and a fresh Tokyo Supabase project were evaluated against portability, CPU, cost and recovery requirements. [Alternatives and consequences](docs/architecture/decisions.md) · [Pinned dependency declarations](package.json)

## Data model and publication

### PostgreSQL source of truth

Use the [29-table dictionary](docs/reference/database-tables.md) for column types, constraints and indexes. The [migration and policy reference](docs/reference/database-behavior.md) covers all 55 ordered files, application functions, triggers and policies. Use [migrations](supabase/migrations) as the ordered schema history. The checked-in [schema snapshot](supabase/schema.sql) represents an earlier baseline. The presence of migrations or operational SQL in Git does not attest to installation.

| Data group | Main relations and invariants |
| --- | --- |
| Catalogue and identity | `games` has canonical UUIDs and public slugs. `game_sources` associates a provider namespace and external ID with one game. Steam app IDs and RAWG IDs have indexed lookup paths. Candidate generation resolves collisions and alias ownership before publication. |
| Auth and collections | Supabase Auth identities map to `profiles`. `user_games`, lists and list items reference profile and/or canonical game identity. Public views filter against owner and visibility rules. Profile names have normalized uniqueness. |
| Ratings and editorial | `reviews`, votes, comments and `editorial_reviews` reference users and canonical games. Verdict score, confidence, community rating and provider scores represent different evidence. |
| Activity and providers | `player_snapshots` holds time-series observations. `steam_reviews` and refresh state control review excerpts. `gx_cache` and calendar month snapshots retain provider results. Provider budgets, usage, scheduler runs and item due state track operational work. |
| Ranked reads | Trigram title/developer/publisher indexes support text lookups. B-tree pools and covering indexes support homepage and Explore ranking paths. GIN supports genre and tag containment. `explore_inputs` holds a narrower classification projection with readiness and fallback handling. |
| Staged publication | `catalogue_source` owns a checkpoint, outbox and sitemap membership when installed. Separate reviewed bundles add dirty-key capture, alias ownership, mutation receipts and guard logic. [Publication migration](supabase/migrations/20261128201800_capture_catalogue_publication.sql) · [Operational SQL](ops/catalogue/publication) |

Base updates and key-only change evidence commit together when the source capture is installed. The newer batched outbox paths reserve contiguous ordered revisions for affected rows and reduce statement-level checkpoint churn. Ordinary non-withdrawal writes use the direct source path. Visibility-reducing mutations use the existing barrier path after the guard requests a rollback. Network work occurs after that rollback and outside the source transaction. The staged coordinator reserves the barrier, retries the source mutation with proof and reconciles receipts. [Guarded mutation implementation](ops/catalogue/transactions) · [PR #47](https://github.com/Yogesh-VG0/VerdictGames/pull/47)

### Incremental publication and retention

The paced reader walks a bounded UUID slice at a time through a restricted public projection. It persists encrypted checkpoints and an attempt budget. After the initial walk, complete dirty-key reconciliation repairs changed or removed titles to a settled source watermark. Certification binds independently verified inventory, exact aliases, visibility, D1 receipts, generation and artifact digests. Static documents and prepared responses are built from this projection. A complete, acknowledged checkpoint permits bounded retention. Pruning must preserve every active capture and recovery horizon. [Catalogue runbook](ops/catalogue/README.md) · [Publication diagrams](docs/architecture/flows.md#catalogue-publication)

A durable sitemap generation independently verifies canonical membership and the withdrawal watermark. The staged reader rejects expired or uncertified snapshots. Worker-first delivery checks withdrawal before serving HTML, redirects or API objects. Rollback requires a generation that still passes current withdrawal checks. The public catalogue pipeline contains no private user or Auth export material.

## Security and recovery

| Boundary | Implementation and evidence |
| --- | --- |
| Auth and authorization | Supabase SSR cookies, Auth callback code exchange, email confirmation and recovery, and server-side identity validation. Admin routes use server-side authorization. Profile creation and names have database and application guards. [Auth handlers](src/app/api/auth) · [Auth support](src/lib/auth) |
| RLS and public/private data | Migrations define table policies and grants for anonymous, authenticated and internal roles. Service-role operations stay server-side. Private responses such as session lookup, library data and viewer-specific state use no-store. Public catalogue responses exclude private user state. [Migrations](supabase/migrations) · [Security workflow](.github/workflows/security-regression.yml) |
| CSRF, redirects and CORS | The request proxy enforces trusted origins on browser mutations. Missing Origin is allowed only for cookie-free calls subject to endpoint authorization. Auth redirects validate a relative path and known origin. The app uses same-origin routes and has no blanket cross-origin access policy. [Proxy](src/proxy.ts) · [Request helpers](src/lib/security/request.ts) |
| Input and rate controls | Handlers validate identifiers and bound body size, query work and upstream waits. The proxy buckets requests by route family. Selected mutations use PostgreSQL-backed shared limits in addition to in-process controls. The staged edge uses separate Durable Object admission and rejects costly work before D1 access when capacity cannot be reserved. |
| Browser and dependency controls | Next configuration includes HSTS, CSP, framing and referrer rules. CI runs lint, audit, type/build checks, isolated migrations, Auth/Storage/RLS checks, provider outage tests, and keyboard, theme and account-switching browser flows. [Next configuration](next.config.ts) · [Quality workflow](.github/workflows/quality-checks.yml) |
| Deletion and withdrawal | Incumbent app visibility and authorization restrictions apply to live reads. The staged offload uses precommit withdrawal barriers, exact alias handling and certified generation checks. Hosted approval is required before it can serve public traffic. |
| Credentials and recovery | Keep provider, database, service-role and cron credentials in the environment or approved secret stores. Backup keys live separately from encrypted packages. Never publish credentials, private account data, raw recovery archives, operational receipts or screenshots with signed-in state. |

A logical database copy is one recovery input. A complete recovery point also needs consistent Auth, managed settings, roles, Vault, Storage bytes, and maintenance evidence. Capture under reviewed resource limits, encrypt before offsite storage, verify downloaded hashes, and restore and test in isolation. Verify which non-database material can actually be restored. A Vercel rollback restores code and routing only. Data changes need their own reviewed inverse and verification. [Catalogue recovery entry points](ops/catalogue/README.md) · [Historical recovery checklist](docs/archive/audits/2026-11-14/RECOVERY_RUNBOOK.md)

## Deployment and maintenance

1. Branch from current `main`, verify the intended diff and open a PR. GitHub requires an up-to-date branch and two checks. [Actions](https://github.com/Yogesh-VG0/VerdictGames/actions)
2. Check Vercel quota and intended project scope before merges that can create a deployment. The repository enables Git deployments for `main` and disables them for other branches. `vercel.json` configures Tokyo Functions and an empty Vercel Cron list. Who owns the deployed aliases still needs Vercel readback. [Vercel configuration](vercel.json)
3. Confirm the READY deployment's commit and WWW/apex assignments. Verify public rendering, a detail page, robots/sitemap, anonymous denial and relevant changed paths. Check an independently reachable rollback deployment. Handle migrations, flags and scheduler handoffs as separate actions.
4. Native GitHub schedules maintain Steam activity and review data, provider discovery and enrichment, upcoming snapshots, curation, mobile evidence, and freshness reports according to enabled gates. The workflow resolves ownership and workload eligibility before invoking bounded scripts. Check job steps, durable claims and provider outcomes. A green run can include a safe deferral. [Native workflow](.github/workflows/scheduled-maintenance.yml) · [Maintenance tools](scripts)
5. The external scheduler is a gated, finite future-slot handoff. Identical plan, actor identity, freshness, pressure and lease checks protect single-writer ownership. Reconcile the final external and first resumed native slots on rollback. [Handoff runbook](ops/maintenance-cron/README.md)

**Operating budget.** Use provider dashboards and reviewed usage windows for Vercel cache writes, transfer and compute, Supabase disk I/O balance, memory, paging and connection load, and Cloudflare account-wide reads, writes, requests, CPU and Storage. Existing resource gates separate ordinary traffic from essential maintenance windows. Dynamic edge routes, intensive exports and optional writes require their own evidence. A Free allowance is a ceiling, and the $0 objective is distinct from a billing audit. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Supabase billing](https://supabase.com/docs/guides/platform/billing-on-supabase)

**Open owner decisions.** Review current pressure windows and the exact guard bundle before source installation or capture. Require authoritative inventory, alias and withdrawal receipts, hosted Auth and deletion verification, route-level performance headroom, and a rollback before any Cloudflare route cutover. Durable sitemap, current-inventory IGDB publication and scheduler transfer each need independent acceptance. Keep approvals and downstream evidence in the private operational record.

## Development and QA

Use the [backend guide](BACKEND_SETUP.md) to configure an isolated stack, verified Auth settings, provider credentials, initial ingestion, environment and rollback. The [verification catalogue](docs/reference/scripts.md) names the relevant test entry points. Start with the [local development guide](docs/development/local.md) and [environment template](.env.example). Use isolated services and synthetic data for accounts, provider outage and security testing. Test the expected entry point and verify any relevant private/public cache boundary. Run both required workflows against the PR head before integrating a change. [Repository instructions](AGENTS.md)

## Engineering improvements

The [historical measurement register](docs/performance/historical-measurements.md) records early UI and SEO checks, Vercel usage, query plans, D1 import, readiness, recovery and source-tier comparisons. The [engineering evidence register](docs/performance/evidence.md) records matched comparisons, sample sizes, dates, workload and activation status. It covers production observation, local application and PostgreSQL fixtures, archived builds, and hosted Cloudflare rehearsals. Production probe bytes are decoded response sizes. Billing, CPU and traffic savings require matching production evidence.

## Decision history and archives

The [development history](docs/architecture/history.md) begins at the March scaffold and includes all 62 PRs from the production baseline. The [decision register](docs/architecture/decisions.md) traces the evolution from the original Vercel/Supabase architecture through Signal, read optimization, staged public catalogue offloading and the post-PR #62 state. [Historical reports](docs/archive/README.md) preserve point-in-time evidence. The local [documentation maintenance skill](.agents/skills/verdict-games-documentation/SKILL.md) describes how to reconcile later releases and validate documentation changes.
