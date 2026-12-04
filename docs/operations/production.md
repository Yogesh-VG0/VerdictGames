# Production operations

[Technical reference](../../DOCUMENTATION.md) · [Architecture](../architecture/flows.md) · [Cutover and recovery procedures](offline-catalogue-cutover.md)

## Serving and data ownership

| Service | Production responsibility |
| --- | --- |
| Vercel Hobby | Canonical `www.verdict.games`, apex redirect, Next.js pages and APIs, session and account changes, and catalogue fallback. The publisher checks both aliases against one Ready deployment in the pinned project. |
| Cloudflare Workers Free | Eligible anonymous game and developer pages, immutable Static Assets and the catalogue sitemap. A compact Worker supplies indexed Search, Compare identity and provider evidence, and qualified Browse snapshots. Vercel keeps the app routes and hydrates cards from authoritative inputs where required. |
| Cloudflare D1 | Public catalogue and derived indexes, Browse and provider snapshots, and signed publication state. A separate D1 database enforces visibility. The completed historical player archive remains available. |
| Supabase Free | Auth, Storage, profiles, libraries, ratings, reviews, editorial authority and the live Steam observation writer. The D1 player writer passed a bounded trial and is disabled. |
| Cloudflare Cron and GitHub Actions | Cloudflare dispatches owned slots with a repository-scoped GitHub App installation. The protected workflow runs maintenance and publication on `main` with scoped provider credentials. |

The laptop and Windows Task Scheduler are outside the production dispatch and publication chain. Keep source restrictions in place while guarded publication uses them. Public assets, aliases, indexed responses, incumbent fallbacks and the sitemap must honor visibility decisions. Account responses stay private.

## Hosted schedule

UTC is authoritative. The Cloudflare trigger checks its ownership plan each tick. GitHub's native counterparts skip externally owned slots. The workflow verifies the scheduler identity, rejects reruns and slots older than 30 minutes, and claims eligible slots durably before writing.

| UTC slots | Job and persistence |
| --- | --- |
| 00:17 and 12:17 | Trending and Steam activity refresh in Supabase. |
| Minute 13 during hours 01–11 and 13–23 | Steam player counts in Supabase. An accepted job can trigger bounded provider and Browse work, static publication, reconciliation or expiry-only renewal when eligible. |
| 02:53, 08:53, 14:53 and 20:53 | Upcoming and community rankings refresh, bounded discovery and qualification, Browse and provider generation updates, and signed static publication and sitemap refresh when inputs qualify. |

Discovery rotates through current proposals and examines one candidate per slot. It qualifies exact provider identity, artwork, canonical slug ownership, source controls and withdrawal state. Existing-game updates use exact provider IDs and preserve editorial and user fields. Supported RAWG descriptions, header artwork and screenshots fill qualified gaps. Release corrections stay within the same year and release classification. IGDB ratings use a separate evidence path. Unsupported input defers automatically.

Legacy source-changing discovery, enrichment, mobile backfill and curated seeding remain fenced by the scoped publication hold. Existing curated lists remain available. The separate bounded weekly IGDB evidence job is read-only. Keep native schedules available for a reviewed ownership rollback. Past slots stay closed. [Slot map](../../ops/maintenance-cron/slots.mjs) · [Maintenance workflow](../../.github/workflows/scheduled-maintenance.yml) · [Ownership handoff](../../ops/maintenance-cron/README.md)

## Budgets and freshness

| Resource | Operating rule |
| --- | --- |
| D1 | Check account-wide UTC-day usage before writes. Free permits 5 million rows read and 100,000 written daily. The publisher admits up to 95,000 writes including durable holds and accounting margin. Reset is 00:00 UTC (05:30 IST). Inspect actual metering before retrying an ambiguous batch. |
| Cloudflare Workers and assets | Observe requests, errors, CPU and Static Assets count. Keep expensive calculations in maintenance and serve precomputed results. |
| Vercel | Compare rolling Hobby ISR reads, writes, transfer and compute with team allowances. Billing data is team-wide. |
| Supabase | Observe timeouts, I/O, memory and paging. Apply the existing gates and keep intensive backfills and exports outside routine operation. |
| RAWG, IGDB and Steam | Check persisted attempt counts, exhaustion and provider responses. Upcoming has 50 RAWG and one Steam attempt per run. Player collection has 36 Steam attempts. Trending has 36 Steam and six IGDB attempts. Separately bounded publisher cohorts use the limits in their adapters. RAWG publishes a 20,000-request monthly Free allowance and attribution requirements. IGDB publishes a four-requests-per-second limit. Use provider-side metering for account-wide consumption where available. |

[Job budgets](../../scripts/lib/maintenance-provider-budget.mjs) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Vercel ISR](https://vercel.com/docs/incremental-static-regeneration/limits-and-pricing) · [RAWG](https://rawg.io/apidocs) · [IGDB](https://api-docs.igdb.com/#rate-limits)

## Signed publication and renewal

1. The hosted job matches source evidence, prepares immutable D1 and asset changes, checks the aliases and visibility certificate, and signs the exact candidate. It reserves writes and claims the transition tied to the incumbent version.
2. Acceptance verifies the game and developer canaries, sitemap, denied routes, and applicable dynamic and indexed readbacks. The job waits a bounded time for edge propagation while the exact deployed Worker and certificate still match.
3. For an accepted release, run **Catalogue publication → verify** on `main` to read the active release, transition receipt, current Vercel deployment and renewal window. For a queued candidate, the same mode checks its pinned preflight. **verify-config** checks connections and provider state. Both modes are read-only.
4. The renewal window starts 90 minutes before expiry and closes 15 minutes before expiry. An eligible frozen-source release can extend by up to seven days with the same generation, assets, sitemap, visibility epoch and source controls. Preparation requires the active version to be the latest upload. An unresolved withdrawal, mismatched upload, stale source or missed window stops renewal.
5. At expiry only the certified visibility-aware fallback may serve eligible pages. Invalid certificates and unverified withdrawals fail closed. Check the catalogue sitemap separately when recovering serving.

Safe renewal verification combines hosted read-only acceptance with fixture-clock tests covering eligibility, same-asset staging, expiry fallback and recovery after a lost response. The rehearsal does not alter production timestamps, deployments, credentials or durable claims.

```sh
node --test ops/catalogue/publication/hosted-recurring-renewal.test.mjs ops/catalogue/publication/renew-scoped-publication.test.mjs ops/catalogue/publication/hosted-publication.test.mjs ops/catalogue/edge/scoped-expiry-fallback.test.mjs ops/maintenance-cron/scheduler.test.mjs
```

## Failure recovery

| Symptom | Response |
| --- | --- |
| Missing or deferred slot | Correlate the Cloudflare trigger, GitHub App dispatch, durable UTC claim and persisted job result. Investigate an ambiguous dispatch by receipt. Let the next owned slot run normally. |
| Promotion or acknowledgement interrupted | Read the exact Worker, certificate and durable transition. If the signed successor is already live, verify canaries and reconcile the existing receipt. Leave an unknown mutation un-replayed. |
| Candidate no longer matches source or routes | Keep the incumbent under its valid certificate. Prepare a fresh candidate or requalify the exact inactive artifact using the existing signed path. Preserve all committed withdrawals in any fallback. |
| Provider outage, resource gate or quota reached | Retain qualified published values and their timestamps. Preserve unfinished evidence for a later bounded slot or quota reset. Investigate repeated deferral or failing public fallback. |
| Authoritative state or credentials lost | Verify recovery in isolation first. Keep release, visibility, provider settings, Auth and Storage evidence together. Check source, route and denial behavior before an authorized production restore. |

Manual intervention is reserved for expired or revoked credentials, persistent provider or quota failure, an ambiguous transition that cannot be reconciled, a visibility mismatch, or an authorized restore. Healthy deferral needs no operator. Keep the retired duplicate archive import, historical journals and preserved rehearsal resources available for recovery.

## Acceptance evidence

| Checkpoint | Evidence |
| --- | --- |
| 4 December, 20:23 IST | A scheduler App run refreshed Upcoming and both community rankings and persisted 12 discovery proposals. That slot had no publishable candidate. The bounded qualification rotation shipped after the run. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47358830532) |
| 4 December, 20:43 IST | The scheduler App acquired one UTC claim and Supabase recorded 36 updated player counts. The same run automatically staged, signed, promoted and acknowledged Ereban: Shadow Legacy's IGDB rating change from 72 to 74. The accepted generation was `0668c512200d`. Static HTML, live detail, exact Search, Compare, Browse acceptance and the sitemap agreed with the release. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47362501761) |
| Public and private readback | Rayman had three screenshots and a public canonical game page. Exact Search and Newest returned its stable slug, Compare returned Castlevania's IGDB 87, and the catalogue sitemap contained 11,564 URLs. The authenticated library and session APIs returned private no-store responses. Anonymous library access returned 401. |
| Browse fallback | The new D1 pointer matched the accepted catalogue generation. Top Rated used a bounded qualified cohort. Newest lacked its extra qualification marker in that generation and the incumbent path returned the live initial page with Rayman first. Trending uses its own job and serving path. |
| Recovery | Production accepted at least two scheduled provider changes after protected hosted reconciliation. The successor version was read back and acknowledged. The propagation fix is in production. [Rayman recovery](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47344816167) · [Castlevania recovery](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47352376914) |
| Free-tier snapshot | Cloudflare reported 406,073 D1 reads and 2,119 writes for the UTC day during acceptance. The Vercel team's 30-day view showed 16.1K ISR reads and 119K writes. These are dated measurements. |

An eligible new-game publication after discovery rotation and the first scheduled expiry-only renewal require future live receipts. The current release expires at 05:30 IST on 19 December 2026. At the current cadence, 04:43 IST is its eligible hourly renewal slot. Fixture tests cover metadata fields that did not naturally change during this observation window. Keep archival history intact while the optional Steam writer handoff remains deferred.
