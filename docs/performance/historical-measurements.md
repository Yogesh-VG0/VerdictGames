# Historical engineering measurements

[Current evidence register](evidence.md) · [Development history](../architecture/history.md)

These entries extend the register to earlier releases, production resource observations and archived experiments. An observed status, a rejected attempt or a bounded correctness test may have no comparable baseline. Sizes use bytes unless labeled otherwise. A historical scope ends at its recorded measurement window.

## Foundation, responsive UI and SEO

| Date / environment | Workload | Before → after | Difference and scope | Evidence and status |
| --- | --- | --- | --- | --- |
| 3 Mar 2026, Git baseline | First useful seeded catalogue | Scaffold → 385 games reported | Initial scale marker, not a measured traffic or growth claim | [Initial product commit](https://github.com/Yogesh-VG0/VerdictGames/commit/c8fa2c6). Current scale comes from separate archived and production receipts. |
| 11 Nov, local production mode with real DB | First and repeat sitemap generation | 17.8 s cold → 25 ms Data Cache-backed repeat | −17.775 s (−99.9%). One cold and one warm request, different cache states | 8,198 unique URLs, no duplicates. Route moved from deployment-time queries to runtime and uses keyset traversal. [Sitemap build repair](../archive/audits/2026-11-11/SITEMAP_BUILD_FIX.md). Current check returned a different 11,599-URL inventory. |
| 11 Nov, historical local incident check | Sitemap cursor page | Late OFFSET plan → indexed cursor for 250 rows, about 242 ms | Qualitative plan change. Old path timing unavailable. 152 unit tests on 18 files passed. | [Sitemap build repair](../archive/audits/2026-11-11/SITEMAP_BUILD_FIX.md). Incumbent runtime lineage. |
| 14–15 Nov, local Chrome | Signal responsive and interaction audit | 54 before → 54 after renders | Nine templates × 3 viewports × 2 themes, plus separate interaction checks. Additional widths 320/820/1024/1100 px and focus, keyboard, error recovery and reduced motion. | 213 unit tests for the change. [Signal report](../archive/audits/2026-11-14/SIGNAL_IMPLEMENTATION.md) · [PR #6](https://github.com/Yogesh-VG0/VerdictGames/pull/6). Signal shipped. |
| November, Cloudflare-archive Chromium rehearsal | UI and controls | 48 baseline renders → 64 successor renders | +16 (+33.3%) renders, different coverage. Four widths 390–1440 px, both themes and reduced motion. | Checked archive search, combined query/sort, spotlight and keyboard. Private archived product acceptance. Hosted production parity is separate. |
| 19 Nov, synthetic Auth/browser in production mode | Confirmation, signup, cross-tab and recovery | 34 recorded assertions and five captures | No matched prior assertion count. Checks include wrong/expired code, explicit submission and replay protection. | [Email flow receipt](../../output/playwright/email-flows/results.json) · [PR #12](https://github.com/Yogesh-VG0/VerdictGames/pull/12). Code flow live; sample did not write hosted data. |

## Query plans, indexes and cache costs

| Date / environment | Workload | Before → after | Absolute and relative delta | Evidence and status |
| --- | --- | --- | --- | --- |
| 18–19 Nov, local PostgreSQL, restored 8,350-game fixture | Same exact 750 ordered Browse Trending IDs | 0.532 → 0.201 ms / 757 → 15 buffer accesses | −0.331 ms (−62.2%) / −742 (−98.0%). Cover index added 1,155,072 B; zero heap fetches. | Generic and custom plans selected the index in local replay. [Product ledger](../audits/2026-11-15/PRODUCT_REFINEMENT.md) · [Cover index](../../supabase/migrations/20261119153400_cover_browse_trending_ids.sql). Hosted installation recorded separately. |
| 18 Nov, anonymous hosted PostgreSQL | Default Browse with new index | Prior 3 s cancellation → 186.662 ms indexed plan | A cancellation provides no timing for a percentage comparison. 152 buffer hits and two physical reads. | Bound custom/generic control plans took 109.064/0.382 ms and matched 150-row ordered payload; these are separate plan/cache samples. [Readback](../../output/targeted-release/hosted-browse-prepared-after-index.json) · [Index](../../supabase/migrations/20261117185654_index_default_browse_pool.sql). Installed in the historical hosted release. |
| November, anonymous hosted PostgreSQL | Compact Explore input load and readiness | 8,355 source rows → 8,355 compact rows | 84 batches at 31.995–195.274 ms server time, zero source writes. Full validation timed out at 3 s on this first attempt. | A later reviewed finalization verified compact parity. [Product ledger](../audits/2026-11-15/PRODUCT_REFINEMENT.md) · [Projection migration](../../supabase/migrations/20261116101802_maintain_live_explore_inputs.sql). |
| November, isolated PostgreSQL captured cohort | Recently Added ranking transfer | 1,428,156 → 565,609 B | −862,547 (−60.4%). 1,000 source rows, 481 eligible over 20 pages, identical ordered IDs and response fields. | [Offline parity receipt](../../output/targeted-release/compact-recent-offline-parity.json), local prototype. |
| 25 Nov, local production mode, same archived data and one sample each | Developer hub serialized API data | 6,987 → 2,077 B | −4,910 (−70.3%). Hades detail API held at 1,579 B. | Both variants repeated as cache HIT, with 10 cold/0 warm fixture reads for the developer route. [PR #28](https://github.com/Yogesh-VG0/VerdictGames/pull/28). Live consolidated lineage. |
| Same trial | Developer HTML / RSC raw sizes | 75,656 → 66,491 B / 27,349 → 19,307 B | −9,165 (−12.1%) / −8,042 (−29.4%). | Same Supergiant route fixture. RSC Brotli 6,799 → 5,242 B (−1,557, −22.9%). Direct ISR billing inference unavailable. [PR #28](https://github.com/Yogesh-VG0/VerdictGames/pull/28). |
| Same trial | Hades cold and repeat wall time | 144 → 131 ms / 4 → 4 ms | −13 ms (−9.0%) cold and 0 ms warm. Hades HTML 96,259 → 96,137 B (−122, −0.13%). | One sample per route/cache variant and same archived loopback data. [PR #28](https://github.com/Yogesh-VG0/VerdictGames/pull/28). |
| Same trial, browser | Initial detail API fan-out | 9 → 8 | −1 (−11.1%). Related Games initial request became viewport-driven, then one request as the rail approached. | Both widths rendered the rail. Detection and rendering are separate from source-query savings. [PR #28](https://github.com/Yogesh-VG0/VerdictGames/pull/28) · [Related Games](https://github.com/Yogesh-VG0/VerdictGames/pull/45). |
| 25 Nov configuration | Game/studio regeneration | 15 → 60 min | +45 min (+300%) interval. Up to 75% fewer time-based opportunities for continually visited routes is theoretical. | Initial cache misses and write units remain. [PR #28](https://github.com/Yogesh-VG0/VerdictGames/pull/28). |

### Vercel dashboard snapshots

From 26 October through 24 November, a rolling project grouping reported 227,359 ISR write units, 27,359 over the then-displayed 200,000 allowance (+13.7%). A separate read on 25 November showed 232,259 and about 3h30m Active CPU against 4h. The later 26 November daily bar rollup was 244,708 units (+44,708, +22.4% versus allowance). These are overlapping rolling windows. They do not measure single-release savings.

A 25 November production-only 12-hour observation showed approximately 1,500 game detail invocations and 2 minutes of active CPU, 460 studio invocations and 38 seconds, 32 homepage invocations and 13 seconds. Related Games showed 73 invocations and 15 seconds. ISR view reported approximately 9,800 write units, 561 read units and 102 time-based revalidations. Route and aggregate provider charts did not reconcile exactly. Source: 24–26 November authenticated dashboard and route receipts. [Deployment and quota context](../../DOCUMENTATION.md#deployment-and-maintenance)

## Hosted edge trials and D1 receipts

| Date / environment | Workload | Result and scope | Activation |
| --- | --- | --- | --- |
| 25–26 Nov, hosted R2 | Original mixed administrative/serving rehearsal | 33 requests, zero invocation errors. p50 2.068 ms and p99 68.209 ms. Object counts were 37 GET, 7 PUT, 7 LIST, 9 HEAD bucket and other admin calls. | Different workload from serving-only. Retired from public architecture. |
| 26 Nov, hosted R2 | Dedicated serving-only minute | 22 requests including 20 full verified 844,731-byte XML GETs. CPU p50/p95/p99 1.318/2.017/2.450 ms and zero invocation errors. | Protected archived rehearsal. No production R2 route used. |
| November, local OpenNext startup | Guarded loopback profile | 29.7 ms active CPU across one 173.0 ms startup window. 13,911.63 KiB raw and 3,053.48 KiB gzip. | Local start-up scope, not Cloudflare-billed CPU. Separate hosted smoke missed Free CPU. |
| 26 Nov, D1 hosted archive | Initial and same-window resume | 4,128 games, 86/174 base batches, 61,750 import writes. With prior account traffic, at least 68,776 known writes. Storage 23,867,392 B. | Guard stopped same-window import. Manifest stayed staging. |
| 27 Nov, same D1 archive | Resumed base and partial supplemental import | 174/174 base, 129/174 supplemental batches, 69,034 writes, 6,528 direct reads, 60,657,664 B staged storage. | Account analytics reported 69,034 writes and 6,919 reads after the run. |
| 28 Nov, same D1 archive | Completed supplemental batches and validation | 129 → 174 supplemental batches (+45, +34.9%). 4,346 writes and 292,194 reads for the final window. Storage 60,657,664 → 64,872,448 B (+4,214,784, +6.9%). | 8,342 games, 76,367 facets, 48,697 observations, matched FTS ordinals and zero orphans. Historical isolated import at `664f7bc`, no production route ownership. |
| November, isolated D1/SQLite and Postgres | Batch idempotency and staging write scope | 101-game source window, 202 changed rows, 11 receipts, batch maximum 20 rows. Lost-reply retry produced no duplicate reservation/writes. Activity-only delta emitted one activity row and zero metadata rows. | Isolated distribution proof for [PR #52](https://github.com/Yogesh-VG0/VerdictGames/pull/52). |

Rehearsal sources are the R2 serving and rollback receipts, OpenNext loopback profile and same-journal Cloudflare import readbacks. These do not share a performance denominator. [Worker topology and data flow](../architecture/flows.md) · [Prepared-path and ranking parity](evidence.md#d1-parity-runtime-and-admission)

## Maintenance and source capture

- **Steam steady slot sample, 29 Nov.** A sampled normal hourly slot group took 10–13 s, 35 Steam calls and 35–36 updates per slot. PR #48 reviewed two specific capped native slots, keeping 12 priority games and reducing the rotation lane to at most 12. The two approved slots did not execute in the measured window, so there is no matched live before/after. Independent set-based writes can replace up to 36 per-row statements in one batch. This is a design ceiling and does not imply equivalent WAL savings. [PR #48](https://github.com/Yogesh-VG0/VerdictGames/pull/48) · [PR #49](https://github.com/Yogesh-VG0/VerdictGames/pull/49)
- **Tokyo Nano empty-host qualification, 30 Nov.** The first 433.246 s fresh empty window failed at 69.34 swap-in, 56.46 swap-out and 113.02 major faults per second. It had zero public app tables, Auth users or Storage objects, 10,819,251 database bytes and 1,141,870,592 committed bytes. A faster-idle second window passed. The restored and optimized phases failed qualification. These are sequential observations with different loads and durations. [Restored trial](evidence.md#recovery-reliability-and-verification)
- **Latest reviewed capture readiness, 30 Nov.** Two Studio samples showed 99% Disk I/O Balance while an independently advancing 64.585 s host interval ended at 350.13 swap-in, 233.48 swap-out and 591.19 major faults/s with 8.87% I/O wait. Earlier intervals were quiet. The campaign retained the host and arming gates. The scheduled task remained in its waiting state. [PR #51](https://github.com/Yogesh-VG0/VerdictGames/pull/51) · [PR #57](https://github.com/Yogesh-VG0/VerdictGames/pull/57)
- **Recovery.** November 14 local replay covered 42 migrations at that checkpoint and verified a synthetic row and privacy grants after restore into a separate database. November 30 isolated tests verified a 2/2/2 fixture. The approved live bounded attempt withheld the partial archive and verified its backend terminated. [Historical runbook](../archive/audits/2026-11-14/RECOVERY_RUNBOOK.md) · [Safe abort](evidence.md#recovery-reliability-and-verification)

### Candidate batch sizes

Isolated PostgreSQL archive replay on 30 November. Each row is one cohort and size, summing statement execution time, physical shared reads, and selected output serialization from game, player and mobile phases. These sums are SQL component evidence, not client end-to-end time. A larger tier processes more records, so metric differences are workload cost rather than speedup. [Paired-pilot design](https://github.com/Yogesh-VG0/VerdictGames/pull/59)

| UUIDs | Typical SQL ms / reads / bytes | Player-heavy SQL ms / reads / bytes | Result |
| ---: | --- | --- | --- |
| 25 | 14.589 / 67 / 111,034 | 15.156 / 60 / 133,760 | Normal campaign ceiling |
| 50 | 16.181 / 54 / 221,160 | 11.440 / 43 / 269,598 | Qualified isolated cohort |
| 100 | 21.155 / 78 / 441,987 | 24.597 / 94 / 541,329 | Qualified isolated cohort and upper approved pilot arm |
| 200 | 39.109 / 171 / 901,274 | 35.640 / 164 / 1,034,587 | Typical sample fit, heavy cohort failed. Tier rejected from the reviewed pilot. |

For the heavy cohort, 25 → 100 increased serialized output by 407,569 B (+304.7%). The 100 → 200 increase was 493,258 B (+91.1%). The ordinary default remains 25 UUIDs, and the exact paired pilot is gated.

## Provider and catalogue qualification

| Environment | Measurement | Result and limitation |
| --- | --- | --- |
| November hosted public Explore verification | Global Top 250 | 250 unique absolute positions. Platform facets retained absolute ranks and stable ties. The supported query/fixture is distinct from current catalogue publication. [Product ledger](../audits/2026-11-15/PRODUCT_REFINEMENT.md) |
| November archive inventory and isolated IGDB evidence | Provider identity and optional fields | 7,412 of 8,342 games had IGDB IDs, 7,296 uniquely, with 58 ambiguous IDs and no typed relationship evidence in that archive. A separate 40-game review observed 40 types, 38 modes, 37 themes, 38 perspectives, 14 franchises and 25 collections. All are archive or bounded provider results. [PR #45](https://github.com/Yogesh-VG0/VerdictGames/pull/45) |
| November consolidated app release | Calendar, featured art, deals and curation | Browser acceptance verified December month coverage, supported price/subscription states, artwork framing and canonicals in the named fixture. The exact curated validation query later restored UUID binding under disabled type discovery. [PR #27](https://github.com/Yogesh-VG0/VerdictGames/pull/27) · [PR #39](https://github.com/Yogesh-VG0/VerdictGames/pull/39) · [PR #58](https://github.com/Yogesh-VG0/VerdictGames/pull/58) |
| November isolated security/quality | Historical suite progression | 152 tests on 11 Nov, 213 on the Signal implementation, 860 passed/one skipped at the coalescing candidate, 866 passed/one skipped at the production code baseline. Scopes and fixtures differ. No test-pass or browser compatibility percentage is derived. [Signal evidence](../archive/audits/2026-11-14/SIGNAL_IMPLEMENTATION.md) · [Latest register](evidence.md#recovery-reliability-and-verification) |
