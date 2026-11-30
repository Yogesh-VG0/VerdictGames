# Engineering evidence

[Technical reference](../../DOCUMENTATION.md) · [Decision history](../architecture/decisions.md) · [Earlier measurements](historical-measurements.md)

Each comparison uses the same workload within its row. Deltas are relative to the first value, rounded independently. An archive measures its own row set. Decoded payload size, compressed storage, metered D1 reads, CPU time and network latency are separate measures. A single observation has no percentage change. Sanitized private receipts are identified by workload and date so maintainers can find the originals through the private operations inventory.

## Production observations

Production baseline [`a36149bc`](https://github.com/Yogesh-VG0/VerdictGames/commit/a36149bc6e3bf62773874719ee80c53e146e1d97), 30 November 2026 IST. Vercel reported the production deployment READY. These are bounded checks, not a traffic or bills analysis.

| Observation | Result and sample | Interpretation |
| --- | --- | --- |
| HTTPS host, homepage and session | One apex request returned 308 to WWW, one WWW request returned 200, and one signed-out session request returned 401 with `private, no-store`. | Live routing and anonymous denial. Homepage response in this sample was private/no-store. |
| Sitemap | One HTTP 200 XML body measured 1,477,325 decoded bytes with 11,599 unique locations. | Live incumbent XML. The historical 28 November verified inventory had the same count. Submission and per-URL indexing are distinct. |
| GX news CDN and Data Cache | One request per route on each of two passes. The first pass observed CDN MISS, and the second CDN HIT. The second responses reported `data-cache-path`. Decoded bodies were 30,616 B for feed and 4,059 B for popular. | [PR #61](https://github.com/Yogesh-VG0/VerdictGames/pull/61) live with [PR #62](https://github.com/Yogesh-VG0/VerdictGames/pull/62). A CDN hit can reuse the original path header. These probes do not measure avoided DB operations across traffic or invoke the outage path. |
| Native workflow | Six recent scheduled runs examined on 30 November. Four succeeded and two skipped. | Operational sample only. Workflow success and individual job writes are distinct. [Latest observed scheduled run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/46458255702) |
| Windows supervisor | A 30 November waiting cycle returned 0. The supervisor reported waiting for readiness and arming. | Registered task execution. No proof of an active campaign or OS reboot recovery. |

### Supabase host pressure

Three equal 30-minute windows on 29 November, before and after an owner-triggered restart. Each post-restart window exceeded all three established paging ceilings. Workload mix differs between windows, so these are observed changes without causal attribution.

| Metric | Before restart | First after, difference | Second after, difference | Project ceiling |
| --- | ---: | ---: | ---: | ---: |
| Swap-in pages/s | 365.32 | 188.29, −177.03 (−48.5%) | 180.64, −184.68 (−50.6%) | 61.37 |
| Swap-out pages/s | 353.63 | 163.71, −189.92 (−53.7%) | 168.98, −184.65 (−52.2%) | 56.61 |
| Major faults/s | 259.61 | 120.28, −139.33 (−53.7%) | 119.80, −139.81 (−53.9%) | 39.71 |
| CPU I/O wait | 11.68% | 3.26%, −8.42 points | 4.20%, −7.48 points | — |
| Busier device reads | 12.69 MB/s | 6.99 MB/s, −5.70 (−44.9%) | 6.21 MB/s, −6.48 (−51.1%) | — |

The seven-day Studio minimum was 0% Disk I/O Balance. A matching minimum was unavailable for the two intervals. The interval SQL totals were 14.45, 10.42 and 11.92 s, with cluster WAL at 2,594, 5,006 and 12,701 B. SQL counters, host paging and burst credits measure different things. [Reviewed Actions evidence](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/46281476779) · [PR #51](https://github.com/Yogesh-VG0/VerdictGames/pull/51)

## Incumbent application

| Date and environment | Change | Before → after | Delta | Sample, evidence and status |
| --- | --- | ---: | ---: | --- |
| 28–29 Nov, local app fixture | Filtered Recently Added cold page DB reads | 6 → 2 | −4 (−66.7%) | One matched fixture shape. Shared ranked IDs and scoped hydration released in [PR #40](https://github.com/Yogesh-VG0/VerdictGames/pull/40). Production savings unmeasured. |
| 29 Nov, local app fixture | Overlapping Browse card hydration reads | 3 → 1 | −2 (−66.7%) | Three equivalent simultaneous caller paths and identical cards. In-process coalescing released in [PR #42](https://github.com/Yogesh-VG0/VerdictGames/pull/42). Similar dynamic sitemap coalescing preserves cache TTL and retry behavior. |
| Nov, local archive comparison | Developer directory cold reads | 10 → 2 | −8 (−80.0%) | One representative archive replay. [PR #32](https://github.com/Yogesh-VG0/VerdictGames/pull/32) was closed; later publisher implementation is gated in [PR #49](https://github.com/Yogesh-VG0/VerdictGames/pull/49). |
| Nov, local app fixture | Tracked-game DB response bytes | 14–15% lower | Absolute values not available in the PR summary | Matched local samples. [PR #31](https://github.com/Yogesh-VG0/VerdictGames/pull/31) was closed as an independent candidate. Billed ISR savings unverified. |
| Nov, local app fixture | Related Games fan-out | 8 DB reads for 12 concurrent callers; 0 on warm repeat | — | Limits 1–12 and an injected timeout. [PR #30](https://github.com/Yogesh-VG0/VerdictGames/pull/30) closed as a standalone candidate. Shared pools also shipped through the consolidated release and [PR #45](https://github.com/Yogesh-VG0/VerdictGames/pull/45). |
| 29 Nov, local app | Game/developer/provider coalescing | Same-key overlapping work shared within an instance | — | Preserved cache key, privacy, deadlines and retries. 860 application tests passed and one skipped. [PR #50](https://github.com/Yogesh-VG0/VerdictGames/pull/50) released. |
| 30 Nov, local app fixtures | GX news lookup and outage copy | Legacy DB-backed path → Data Cache fill plus bounded backup write, warm hit skips DB | — | Tests cover fills, repeats, expiry and provider error. Exact-head Actions passed. Production DB and latency savings unmeasured. [PR #61](https://github.com/Yogesh-VG0/VerdictGames/pull/61) · [PR #62](https://github.com/Yogesh-VG0/VerdictGames/pull/62) |

A November public archive restored 8,355 source game rows and 48,751 player observations. The game table footprint was 17.04 MB heap, 7.69 MB indexes and 9.01 MB TOAST in that restore. The locally replayed exact slug lookup used three shared blocks. A proposed developer DISTINCT scan took 7.670 ms for 1,000 rows against 1.322 ms on the incumbent index-only page (+6.348 ms, +480.2%). This is one plan comparison, with different uniqueness semantics. The proposed DISTINCT was rejected. Source: archived public-catalogue replay, November 2026. [Directory implementation lineage](https://github.com/Yogesh-VG0/VerdictGames/pull/32)

A related-game SQL experiment matched seven branch memberships and ordering for three archived targets. For the Hades sample, batched DB serialization went from 298,479 to 146,105 B (−152,374, −51.1%) and measured 6.91 to 3.10 ms (−3.81, −55.1%). This is a single per-title plan sample within the three-target replay. The application retained bounded indexed reads. The experimental one-statement SQL path was not released. Source: November archive benchmark, recorded alongside [PR #30](https://github.com/Yogesh-VG0/VerdictGames/pull/30).

## PostgreSQL guard and WAL

| Date and workload | Before → after | Absolute and percent change | Result |
| --- | --- | --- | --- |
| 30 Nov, 24-row snapshot INSERT, six alternating runs per variant | 10,676 → 9,008 median WAL B | −1,668 B (−15.6%) | Statement batching reduced checkpoint overhead against the previous guarded bundle. [PR #60](https://github.com/Yogesh-VG0/VerdictGames/pull/60) merged; installation gated. |
| 30 Nov, 24-row activity UPDATE, six alternating runs per variant | 14,048 → 12,380 median WAL B | −1,668 B (−11.9%) | Same isolated harness. WAL still exceeded unguarded baseline. Same PR and activation boundary. |
| 30 Nov, 256-game isolated guard fixture, single metadata statement | 0.149 → 1.903 ms; 265 → 265 WAL B | +1.754 ms (+1,177.2%); 0 B (0%) | Single timing, sensitive to submillisecond baseline. Measured with the original PR #57 guard, before #60 batching. |
| 30 Nov, same fixture, single 24-row activity statement | 0.449 → 3.040 ms; 6,168 → 6,275 WAL B | +2.591 ms (+577.1%); +107 B (+1.7%) | Statement counters from the original guard fixture. Keep separate from PR #60's alternating transaction-level WAL. |
| 30 Nov, same fixture, atomic installation and rollback | 31.517 ms and 634,240 WAL B to install; 10.517 ms and 24,272 WAL B to roll back | Separate operations | One successful install and rollback. An injected lock conflict aborted atomically after 335.578 ms of client time. Source: isolated guard cost receipt, [PR #57](https://github.com/Yogesh-VG0/VerdictGames/pull/57). |

An earlier matched PostgreSQL 18 prototype used two runs per mode, each with 30 Steam-like batches, 100 review/library transactions, 100 profile reads, and 20 enrichment updates. Key-only capture reduced WAL from 798,296–809,536 B to 459,688–464,496 B per round (approximately 42–43% in the recorded matched rounds). Control without capture measured 215,024–320,272 B. Review/library p95 moved from 3.02–4.52 to 0.61–1.05 ms, with control at 0.74–0.77 ms. Keep this historical prototype distinct from PR #60 and live load. Source: isolated dirty-capture benchmark, integrated publication lineage [PR #52](https://github.com/Yogesh-VG0/VerdictGames/pull/52).

## Cloudflare and portable catalogue

### Static export

One November archived Next export produced 8,342 game pages, 3,201 developer hubs and 17 supporting HTML files. The generated XML had 11,556 unique URLs, matching all 11,543 catalogue canonicals. Archive eligibility explains the difference from source-row count. The full build receipt records 90.724 s and a peak Node working set of 1,887,051,776 B (1.89 GB decimal). Matched standard and compact asset inventories follow.

| Measure | Standard export | Compact export | Change |
| --- | ---: | ---: | ---: |
| Files | 69,459 | 11,744 | −57,715 (−83.1%) |
| Raw bytes | 1,460,232,445 | 860,774,731 | −599,457,714 (−41.1%) |
| Independently gzipped bytes | 386,285,093 | 192,881,759 | −193,403,334 (−50.1%) |
| Files below 20,000-asset budget | Exceeded by 49,459 | 8,256 remaining | 41.3% budget headroom for this archive |

The compact archive's independent gzip calculation was 667,892,972 B smaller than its raw output (77.6%). This is compression of the build inventory, separate from CDN transfer and paid usage. Source: sanitized local full-catalogue build and asset receipts, November 2026. [Asset limits](https://developers.cloudflare.com/workers/platform/limits/)

### D1 parity, runtime and admission

| Workload and sample | Result | Deployment boundary |
| --- | --- | --- |
| Private 494-game hosted Worker rehearsal, 37 invocations | CPU p50/p95/p99 1.046/6.641/7.985 ms. Zero platform errors. Follow-up game detail and Compare p99 were 3 and 2 ms with five events each. | Hosted rehearsal, November. Small cohort, previews disabled afterward. |
| OpenNext guarded About trial, 16 invocations | CPU p50/p95/p99 56.340/532.558/532.558 ms. | Isolated hosted probe, November. Too high for the 10 ms Free target. Different path than native Worker trials. |
| Local workerd, broad fresh `a` + PC, ten parity query shapes | Main-statement D1 reads 18,829 → 92 (−18,737, −99.5%), SQL time 46–47 → 7–9 ms. Fresh test returned 25 cards and 59,234 B on both paths. HTTP wall ranges moved from 96–106 to 156–166 ms. | One matched featured query within the ten-shape sweep. Manifest and page hydration add reads. Byte-for-byte parity before and after expiry. Local synthetic, November. |
| Hosted prepared broad Recently Added with PC + Action | 7,496 → 1 catalogue read (−7,495, −99.99%); prepared first and repeat CPU 12 and 4 ms. | Archived path, November 29. Additional visibility reads are separate. First observed invocation still exceeded Free CPU. |
| Hosted sealed archive, six prepared route responses | All six response hashes matched. One catalogue and four visibility reads each. First authenticated prepared probes ran at 3 and 6 ms CPU, repeats and next page at 2–4 ms. | November 29. Lazy unindexed fallback ran at 39 ms CPU and 1,674 reads. Another rare-facet fallback took 15 ms and 184 reads. These paths did not qualify for public Workers Free. |
| Hosted admission, 24 concurrent requests | 9 admitted with one RPC and three reads each; 15 denied with one RPC, zero D1 reads and retryable 503. | November 28 protected rehearsal. Namespace billing analytics and hosted UTC rollover were unverified. |
| Isolated metered read, one D1 schema request | 49 reads and zero writes. | Private schema read, November 29. Empty account analytics cannot establish zero account writes. |

Sources: protected archive search, admission and sealed-catalogue receipts. Shared implementation lineage is [PR #52](https://github.com/Yogesh-VG0/VerdictGames/pull/52). These measurements establish selected path behavior and identify remaining gates. They do not certify a current generation or project-wide CPU and cost.

## Recovery, reliability and verification

| Date and environment | Evidence | Result and scope |
| --- | --- | --- |
| 30 Nov, local PostgreSQL | [PR #54](https://github.com/Yogesh-VG0/VerdictGames/pull/54) | Native dump and restore recovered synthetic table counts 2/2/2. Deadline, output-budget and telemetry controls withheld partial archives. |
| 30 Nov, live bounded export | Paced monitor terminal and cleanup receipts; [PR #55](https://github.com/Yogesh-VG0/VerdictGames/pull/55) | One launched export reached its host budget after about 64 s from the start marker. Public service probes remained accepted. It returned exit 1, retained no archive and reported zero active export sessions after cleanup. Earlier preflight refusals and a local executable refusal are separate events. |
| 30 Nov, isolated Tokyo Nano rehearsal | Matched empty/restored/optimized trial receipts | One empty 300.86 s interval passed paging ceilings at 2.79 swap-in, 0 swap-out and 8.31 major faults/s. The complete restored window (7 samples, 1,808.79 s) observed 74.43 swap-in, 50.05 swap-out and 89.00 major faults/s. The optimized window stopped after 3 samples and 603.01 s at 72.85, 63.45 and 84.93 respectively. Both restored phases exceeded paging criteria. Unequal durations and changing load prevent a matched percentage comparison. The migration did not qualify. |
| 30 Nov, local Windows, code at production baseline | Application and Node test runs | 866 application tests passed and one skipped across 109 discovered files. 44 maintenance, publication and scheduler tests passed. |
| 30 Nov, PR #62 exact head | [Quality run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/46437060652) · [Security run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/46437060596) | Both required jobs passed. Security exercises synthetic Auth/Data API/Storage, migration and restore, local browser flows, provider outages and account isolation. It is not a hosted penetration test or all-browser certification. |
| 23–30 Nov, local and GitHub | [PR #27 quality](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/45562905556) · [PR #27 security](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/45562905452) · [PR #59](https://github.com/Yogesh-VG0/VerdictGames/pull/59) | Browser checks cover representative responsive layouts and auth flows. Campaign fixtures cover encrypted resume, deletion repair, replay safety, concurrent ownership and exactly six budgeted paired-pilot attempts. Scopes differ across suites. |

The cost objective is **$0/month** for infrastructure service charges. Provider plan limits and theoretical maximums are capacity constraints. Current utilization, Cloudflare account-wide usage after a cutover, Vercel savings and invoice-level savings are unmeasured here. [Deployment budget](../../DOCUMENTATION.md#deployment-and-maintenance)
