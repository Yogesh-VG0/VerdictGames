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
| 15:37 | The independent GitHub-native **Catalogue health** workflow checks durable maintenance receipts and three rotating production game routes. Native delivery can be delayed or missed. |

Discovery rotates through current proposals and examines one candidate per slot. It qualifies exact provider identity, artwork, canonical slug ownership, source controls and withdrawal state. Existing-game updates use exact provider IDs and preserve editorial and user fields. Supported RAWG descriptions, header artwork and screenshots fill qualified gaps. IGDB ratings use a separate evidence path. Unsupported input defers automatically.

Legacy whole-catalogue discovery, enrichment, mobile backfill and list sweeps remain fenced by the scoped publication hold. The separate bounded weekly IGDB evidence job is read-only. Keep native schedules available for a reviewed ownership rollback. Past slots stay closed. [Slot map](../../ops/maintenance-cron/slots.mjs) · [Maintenance workflow](../../.github/workflows/scheduled-maintenance.yml) · [Ownership handoff](../../ops/maintenance-cron/README.md)

### Workload coverage and remaining limits

| Category | Serving or maintenance path |
| --- | --- |
| Steam activity and player counts | Hosted incumbent collects and persists observations. The D1 handoff is deferred and only the incumbent writes new observations. |
| Steam review excerpts | `CATALOGUE_BOUNDED_STEAM_REVIEWS` schedules one cache refresh at 04:13, 10:13, 16:13 and 22:13 UTC after a success and one claim on the owned player slot. The refresh updates Steam excerpt and retry state. An authorized operator may submit a fresh one-game dispatch with `job=refresh-steam-reviews` and `review_limit=1`. The same short admission gate applies. |
| Steam aggregate evidence | `CATALOGUE_HOSTED_STEAM_AGGREGATES` admits at most one all-language Steam-purchaser summary per provider shard. Repeated shard visits rotate through exact, unique Steam mappings. The signed release records the app ID, observation time, rating label and consistent total, positive and negative counts. Catalogue detail exposes this separately from Steam excerpt counts, Verdict scores and user ratings. |
| Standard, popular Steam and deep discovery | `CATALOGUE_HOSTED_DISCOVERY_ROTATION` adds one recent-release, Steam-chart, or historical RAWG cohort to three daily Upcoming slots. The fourth slot stays with Upcoming. The rotating candidates get the same private exact identity and publication checks. A Steam-chart candidate must agree with its independently linked RAWG store app ID. |
| RAWG and IGDB refresh | The signed publisher handles supported provider ratings, qualified artwork and metadata gaps, screenshots and same-year corrections. With `CATALOGUE_HOSTED_RELEASE_CORRECTIONS`, it can publish an already-authoritative cross-year date or a confirmed Upcoming or Early Access transition to full release. It requires a matching exact-ID RAWG date and authoritative lifecycle, updates the affected developer page and Search year index, and requalifies Browse through the existing path. IGDB evidence collection can observe more relationships than the signed renderer consumes. |
| Upcoming, Trending and community rankings | Live scheduled snapshots and rankings. Release calendar uses validated month data and precision. TBA stays undated and Early Access is distinct from a confirmed full release. |
| Related games and personalized recommendations | Live bounded application reads over current persisted labels, identity, activity and user library signals. They need no independent bulk rewrite. |
| Android and iOS | `CATALOGUE_BOUNDED_MOBILE_REVERIFY` compares at most one already-verified record per store at the 10:13 UTC owned player slot. It checks provider ID, official store URL, title, developer and game classification. Its durable receipt records successful and deferred matches. It leaves current listings intact when a provider is unavailable or has changed identity. The old bulk backfill stays off. |
| Curated and personal lists | `CATALOGUE_BOUNDED_CURATION` processes one managed list per eligible slot. It rereads public scope, keeps qualifying placements and their membership IDs, and preserves edits and user lists. Three slots rotate ordinary lists. The 20:53 UTC slot handles annual editions, requires twelve qualified entries and prioritizes the next year in December. Older editions remain archived. The indie list requires real main-story playtime. IGDB time to credits is separate evidence. |
| Deals, Free to Play, GX news, achievements and supplementals | Existing cache-backed or bounded request-time adapters remain the refresh path. CheapShark, GX, Steam achievements, Wikipedia, HLTB and mobile records have their own identity and availability rules. An unavailable provider must not emit invented values or overwrite the last valid snapshot. |
| Maintenance health | `CATALOGUE_HOSTED_HEALTH_CHECK` reports stale active jobs at 04:13 and 16:13 UTC. The 15:37 UTC **Catalogue health** workflow reads the same durable receipts without Cloudflare or a primary job claim. GitHub records overdue jobs as a failed check. Cloudflare's dispatch logs expose rejected or ambiguous dispatch. The health report uses the active jobs and gates, leaving held legacy jobs out of its overdue list. |
| Incremental backfill | Narrow metadata and discovery rotation supersede routine full rescans. Historical backfills remain controlled recovery work. Preserve exact source evidence and the existing host-readiness gate for any wider job. |

Companion jobs need an unexpired trusted slot, one durable claim, a successful primary job, a short database pressure check, and scoped time limits. Steam excerpt selection uses a rotating 32-key page. Ordinary list discovery rotates through 96 entries of the score index and rechecks previous placements. Provider requests run outside catalogue mutation transactions. The reviewed host-readiness policy continues to govern the legacy batches. [Companion runner](../../scripts/run-hosted-companion-maintenance.mjs) · [List ownership checks](../../scripts/lib/curated-publisher.mjs)

For an exceptional managed-list repair, the authorized operator can run **Scheduled maintenance → seed-curated-lists** with one exact `curated_list` slug and up to four reviewed `slug:IGDB` pairs in `curated_entries`. `curated_preview` defaults to true. The preview checks exact current identity, public eligibility and list ownership before the separately scoped additive apply. Existing membership IDs and positions are preserved, and edits or seed-hash drift stop the repair. Regular repair and annual transition use the automatic rotation.

The 4 December editorial review matched 32 proposed source titles and assessed 41 placements from the archived provider receipts. Twenty matched current eligibility and existing membership, 19 matched the placement rules and were absent, and two lacked the exact current provider mapping. That evidence can inform managed selection. Complete lists and user or editorial overrides must still pass the current publication checks before changing.

On 4 December, the current Indie Under 20 Hours shortlist found no source records satisfying the playtime and other entry rules. The current archived Most Wanted 2026 page had no eligible upcoming entries, and the 2027 snapshot had fewer verified candidates than the annual publication target. Public listings omit an empty managed collection while retaining the editorial URL and underlying placements.

Protected repairs committed nine Recent Horror, seven Single-Player RPG and eleven Critically Acclaimed 2024 placements after preview and ownership checks. The public cards may lag their database receipts during revalidation. Wider previews for Best Strategy and Sci-Fi Epics stopped at the SQL deadline. The 21:43 IST scheduled run's player collection succeeded and its excerpt query hit the same deadline before contacting Steam. The follow-up uses the existing indexes and leaves the timeout unchanged. [Horror](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47372792360) · [RPG](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47372873058) · [2024](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47373005673) · [21:43 slot](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47373591516)

The approved additive repair appended Rusty's Retirement, Satisfactory and Balatro to Best Strategy and Marvel's Spider-Man Remastered to Sci-Fi Epics. Both public list endpoints returned the reviewed placements. Each transaction retained the existing membership IDs, positions and editorial content. The two unqualified mappings were outside the repair. [Best Strategy receipt](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47396242146) · [Sci-Fi Epics receipt](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47396540243)

## Budgets and freshness

| Resource | Operating rule |
| --- | --- |
| D1 | Check account-wide UTC-day usage before writes. Free permits 5 million rows read and 100,000 written daily. The publisher admits up to 95,000 writes including durable holds and accounting margin. Reset is 00:00 UTC (05:30 IST). Inspect actual metering before retrying an ambiguous batch. |
| Cloudflare Workers and assets | Observe requests, errors, CPU and Static Assets count. Keep expensive calculations in maintenance and serve precomputed results. |
| Vercel | Compare rolling Hobby ISR reads, writes, transfer and compute with team allowances. Billing data is team-wide. |
| Supabase | Observe timeouts, I/O, memory and paging. Apply the existing gates and keep intensive backfills and exports outside routine operation. |
| RAWG, IGDB and Steam | Check persisted attempt counts, exhaustion and provider responses. Upcoming has at most 50 RAWG and three Steam attempts per run when the rotation uses the chart lane. Player collection has 36 Steam attempts. Trending has 36 Steam and six IGDB attempts. Separately bounded publisher cohorts use the limits in their adapters. RAWG publishes a 20,000-request monthly Free allowance and attribution requirements. IGDB publishes a four-requests-per-second limit. Use provider-side metering for account-wide consumption where available. |

[Job budgets](../../scripts/lib/maintenance-provider-budget.mjs) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Vercel ISR](https://vercel.com/docs/incremental-static-regeneration/limits-and-pricing) · [RAWG](https://rawg.io/apidocs) · [IGDB](https://api-docs.igdb.com/#rate-limits)

## Signed publication and renewal

1. The hosted job matches source evidence, prepares immutable D1 and asset changes, checks the aliases and visibility certificate, and signs the exact candidate. It reserves writes and claims the transition tied to the incumbent version.
2. Acceptance verifies the game and developer canaries, sitemap, denied routes, and applicable dynamic and indexed readbacks. The job waits a bounded time for edge propagation while the exact deployed Worker and certificate still match.
3. For an accepted release, run **Catalogue publication → verify** on `main` to read the active release, transition receipt, current Vercel deployment and renewal window. For a queued candidate, the same mode checks its pinned preflight. **verify-config** checks connections and provider state. Both modes are read-only.
4. The recurring renewal window starts 150 minutes before expiry and closes 15 minutes before expiry. The initial renewal keeps its previously approved 90-minute start. An eligible frozen-source release can extend by up to seven days with the same generation, assets, sitemap, visibility epoch and source controls. Preparation requires the active version to be the latest upload. An unresolved withdrawal, mismatched upload, stale source or missed window stops renewal.

   If player collection fails in a fresh slot owned by the trusted dispatcher, the publisher can recheck an existing signed renewal or prepare one from the exact accepted transition. The fallback skips provider collection, Browse publication, discovery and metadata candidates.
5. At expiry only the certified visibility-aware fallback may serve eligible pages. Invalid certificates and unverified withdrawals fail closed. Check the catalogue sitemap separately when recovering serving.

Safe renewal verification combines hosted read-only acceptance with fixture-clock tests covering eligibility, same-asset staging, expiry fallback and recovery after a lost response. The rehearsal does not alter production timestamps, deployments, credentials or durable claims.

```sh
node --test ops/catalogue/publication/hosted-recurring-renewal.test.mjs ops/catalogue/publication/renew-scoped-publication.test.mjs ops/catalogue/publication/hosted-publication.test.mjs ops/catalogue/edge/scoped-expiry-fallback.test.mjs ops/maintenance-cron/scheduler.test.mjs
```

## Failure recovery

The projection lane allocates 48 of its 1,125 daily permits to six independent publication candidates. Each reservation holds eight permits and 256 rows. Ordinary reads retain at least 1,077 permits, and both kinds of work share the existing 36,000-row ceiling. Before deploying the admission owner, preserve the live SQLite counters, compact-reader binding and signed Worker's current upload and deployment. Inspect the meter after deployment and reconcile the exact waiting candidate through the protected publisher.

### PostgreSQL player observation mirror

PostgreSQL remains the only production Steam collector. The mirror writes the existing D1 latest-activity overlay and logs an atomic checkpoint in the existing hosted player receipt table. The mirror performs no provider requests or signed static publications. PostgreSQL history retains its existing IDs and retention policy. The overlay ID identifies the mirror receipt and is separate from any source history ID.

1. Leave `CATALOGUE_PLAYER_MIRROR_ENABLED` off until the reviewed database operation has been authorized and qualified. Confirm that the exclusive D1 collector flag is off. Record the accepted generation, source-control digest, existing probe grants and D1 checkpoint inventory.
2. Use the existing database operator on project `vjzsvnaswronkctazarn` to apply the exact reviewed [install SQL](../../ops/catalogue/publication/install-player-mirror.sql). It creates one private outbox and a narrow committed-observation view, and adds a row trigger limited to advancing Steam player counts for unchanged identities from the tagged PostgreSQL collector. It grants the existing publisher probe schema usage and SELECT on the view. Confirm that the probe cannot read the outbox, player history or game tables, and that API roles cannot use the view. Compare the original signed source-control digest after installation.
3. Verify that a tagged production collector transaction commits a bounded source receipt, including any legitimate zero, and that the protected scheduled mirror reads it and writes at most 96 overlays plus one D1 checkpoint per slot under the existing write budget. Check exact Steam AppIDs, current generation, pending visibility count and independent D1 readback. Validate an interrupted acknowledgement and the next slot's checkpoint advance on isolated PostgreSQL and D1 before production activation.
4. Validate rendered signed routes and caching separately. The exact compact activity route uses the current certificate and current AppID, and the browser must show observation time as well as count. Compare provider age with capture-to-readback lag in the receipt. A skipped or budget-deferred run leaves the checkpoint in place. Disable the flag to stop both new capture and hosted mirroring. Keep the outbox and checkpoint available for restart.

Historical observations lack a committed Steam AppID receipt even when their current mappings agree across stores. Hold those rows for later exact evidence and use the existing collection rotation for new qualified observations. Avoid treating the rolling comparison as a sealed projection or applying scoring repairs through this mirror. Track source outbox growth before setting any retention. Prune only revisions that have a verified durable edge checkpoint.

Once the live UTC day has more than three bookings, the old admission owner can overstate ordinary capacity. If rollback is required that day, use a qualified three-booking version with the nonnegative reservation calculation. The original version is eligible again only after the UTC rollover. Never reset or refund the active counter to recover a publication slot.

| Symptom | Response |
| --- | --- |
| Missing or deferred slot | Correlate the Cloudflare trigger, GitHub App dispatch, durable UTC claim and persisted job result. Investigate an ambiguous dispatch by receipt. Let the next owned slot run normally. |
| Promotion or acknowledgement interrupted | Read the exact Worker, certificate and durable transition. If the signed successor is already live, verify canaries and reconcile the existing receipt. Leave an unknown mutation un-replayed. |
| Promotion rolled back | The hosted publisher checks Cloudflare deployment history against the exact signed claim, verifies the certified incumbent and current source controls, and records the archived claim and signed evidence under the D1 write budget. A later attempt requires fresh admission. A second failure ends retries of that immutable upload and requires a fresh signed candidate. |
| Candidate no longer matches source or routes | Keep the incumbent under its valid certificate. Prepare a fresh candidate or requalify the exact inactive artifact using the existing signed path. Preserve all committed withdrawals in any fallback. |
| Provider outage, resource gate or quota reached | Retain qualified published values and their timestamps. Preserve unfinished evidence for a later bounded slot or quota reset. Investigate repeated deferral or failing public fallback. |
| Authoritative state or credentials lost | Verify recovery in isolation first. Keep release, visibility, provider settings, Auth and Storage evidence together. Check source, route and denial behavior before an authorized production restore. |

Manual intervention is reserved for expired or revoked credentials, persistent provider or quota failure, an ambiguous transition that cannot be reconciled, a visibility mismatch, or an authorized restore. Healthy deferral needs no operator. Keep the retired duplicate archive import, historical journals and preserved rehearsal resources available for recovery.

The transition journal records promotion, certificate and rollback intent before those mutations. A durable claim without promotion intent can recover after the incumbent and provider history agree. A confirmed promotion followed by a confirmed rollback can recover only if the incumbent certificate, manifest, visibility epoch, current source controls and denial checks still agree. The publisher archives the original signed attempt before admitting further work. After promotion it verifies the activation fence before checking public propagation. Public and sitemap acceptance follow certificate activation. An unknown certificate response keeps the Worker fenced while the publisher reads back the exact successor. A missing acknowledgement can reconcile an already-active successor by live readback.

At the 23:43 IST slot on 4 December, the publisher staged and claimed the signed BALL x PIT Steam aggregate. A check timed out after promotion and before certificate activation. The original log identifies that interval. Cloudflare history showed the successor followed by automatic restoration of the incumbent. The incumbent certificate and manifest still matched, with zero pending visibility operations. Its public game page and sitemap returned HTTP 200. On 5 December, the protected publisher archived the original claim after verifying those facts and the source controls. A separate invocation requalified the exact signed assets for the live aliases, recorded new intent, activated the certificate and acknowledged the release. [Original transition](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47395479452) · [Rollback reconciliation](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47404064246) · [Accepted release](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47404256107)

## Acceptance evidence

| Checkpoint | Evidence |
| --- | --- |
| 4 December, 20:23 IST | A scheduler App run refreshed Upcoming and both community rankings and persisted 12 discovery proposals. That slot had no publishable candidate. The bounded qualification rotation shipped after the run. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47358830532) |
| 4 December, 20:43 IST | The scheduler App acquired one UTC claim and Supabase recorded 36 updated player counts. The same run automatically staged, signed, promoted and acknowledged Ereban: Shadow Legacy's IGDB rating change from 72 to 74. The accepted generation was `0668c512200d`. Static HTML, live detail, exact Search, Compare, Browse acceptance and the sitemap agreed with the release. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47362501761) |
| 4 December, 22:32 IST | The hosted freshness check flagged the overdue Steam excerpt job. The native independent run remains scheduled separately. [Freshness result](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47382474129) |
| 4 December, 22:43 IST | The owned player slot persisted 36 observations. The publisher stored 74 IGDB evidence records and one all-language Steam aggregate, for Farming Simulator 19. The database readback confirmed 76,535 Steam-purchaser reviews. The release and its 11,791-file checkpoint stayed active during collection. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47384724219) |
| 4 December, 23:43 IST | Hosted provider rotation persisted three RAWG records, 91 IGDB records and one Steam aggregate, for BALL x PIT. Browse published a qualified snapshot. Newest used its incumbent ordering after the extra source returned 503. The signed static successor stopped at an unaccepted claim after rollback. [Hosted run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47395479452) |
| 4 December, 23:51 IST | One protected Steam excerpt refresh wrote 17 excerpts for Dynasty Warriors 8: Xtreme Legends Complete Edition. The public API returned 17 unique excerpts and the exact fresh persisted fetch timestamp. The 03:43 IST automatic slot remains scheduled. [Hosted refresh](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47396685689) |
| 5 December, 00:36 IST | Accepted signed generation `bf58d6176668`. The public BALL x PIT page and dynamic game API displayed 28,628 Steam-purchaser reviews across all languages, including 27,227 positive and 1,401 negative reviews for app 2062430. Search and Compare agreed with the detail API on identity, Verdict score 91, user rating 96 and the existing review-count projection. The generation-bound sitemap returned the canonical game URL. [Accepted release](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47404256107) · [Public page](https://www.verdict.games/game/ball-x-pit) |
| 5 December, 00:37 IST | A separate protected run verified both production aliases, the active certificate and the latest uploaded Worker. Recurring renewal was enabled and the account reported 2,830 D1 writes that UTC day. Discovery remains enabled and can use the accepted generation in the next owned slot. [Readiness receipt](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47404851976) |
| 5 December, 14:23 and 20:23 IST | The automatic slots saved their Upcoming and discovery results. Both publication runs picked up the same older Metro 2039 proposal with an empty developer identity. The publisher now records ordinary qualification deferrals and can consider the next eligible proposal. Invalid evidence, failed provider requests and uncertain recovery still fail closed. An interrupted discovery upload must requalify its original receipt. [14:23 run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47501422325) · [20:23 run](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47533089311) |
| 5 December, 15:43 IST | The automatic mobile job verified two records. The signed publisher accepted generation `cec198da15cb`. [Hosted receipt](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47508288701) |
| 5 December, 19:43 IST | The signed publisher accepted generation `211d879f9878`. The same run retained the incumbent Newest order after its qualification query timed out. Newest now uses bounded date-index scans for the same 500-candidate cohort. A failed range defers qualification. [Hosted receipt](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47529337930) |
| Public and private readback | Rayman had three screenshots and a public canonical game page. Exact Search and Newest returned its stable slug, Compare returned Castlevania's IGDB 87, and the catalogue sitemap contained 11,564 URLs. The authenticated library and session APIs returned private no-store responses. Anonymous library access returned 401. |
| Bounded provider adapter checks | A live read of one existing public record per mobile store matched Google's and Apple's exact IDs and publisher names. A live Steam read returned a balanced all-language aggregate. These adapter checks did not change public records. Fixture tests cover signed Steam evidence, an Early Access cross-year correction and preservation of Search's verified mobile tokens. [Steam review API](https://partner.steamgames.com/doc/store/getreviews) · [Apple lookup API](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/LookupExamples.html) |
| Browse fallback | The new D1 pointer matched the accepted catalogue generation. Top Rated used a bounded qualified cohort. Newest lacked its extra qualification marker in that generation and the incumbent path returned the live initial page with Rayman first. Trending uses its own job and serving path. |
| Recovery | Production accepted at least two scheduled provider changes after protected hosted reconciliation. The successor version was read back and acknowledged. The propagation fix is in production. [Rayman recovery](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47344816167) · [Castlevania recovery](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47352376914) |
| Free-tier snapshot | Cloudflare reported 406,073 D1 reads and 2,119 writes for the UTC day during acceptance. The Vercel team's 30-day view showed 16.1K ISR reads and 119K writes. These are dated measurements. |

### Next scheduled acceptance

| IST | Required receipt |
| --- | --- |
| Daily, 21:07 | Check the native **Catalogue health** run for an executed durable receipt check and an executed three-route rotation. Use the job conclusion and the individual step results. |
| 6 December, 02:23 | Check the next automatic discovery slot for a recorded deferral or an accepted signed release. A new production identity still requires fresh provider identity and artwork evidence. |
| 19 December, 03:43 and 04:43 | The existing hourly dispatch has two eligible opportunities for the current expiry. If the earlier dispatch is missed, the later slot can qualify the same accepted generation. Verify the active expiry before using these times for incident recovery. |

An eligible new game or authoritative release correction needs its own live signed receipt. Fixture tests cover changes that did not naturally occur during acceptance. Keep the incumbent Steam observation writer and the 48,697 archived observations. Keep the active generation and its certified rollback versions, the latest accepted asset inventories and the catalogue and visibility recovery bookmarks. Browse keeps two generations. Static inventory recovery keeps three checkpoints. Preserve the encrypted Supabase archive and sealed newer observation candidates.
## Game detail reliability

Game pages and metadata share the same cached authoritative row. Mobile store verification, published provider projections and player activity can refresh through the detail API. A temporary dependency error leaves a previously rendered document intact. A confirmed missing or restricted identity returns the existing public not-found response with no cacheable API error body. Visibility and withdrawal checks remain authoritative for both serving paths.

Run the local catalogue regression with an existing public D1 SQLite snapshot, the current certified catalogue sitemap, a new output directory and any verified public row overlays required to match the sitemap.

```sh
node ops/catalogue/app/static-proof/audit-game-documents.mjs snapshot.sqlite sitemap-catalogue.xml audit-output current-public-rows.json
```

Create the output directory first. The audit uses isolated public fixtures to render all listed game routes with a production Next.js build. It reports missing artwork and metadata, shared provider IDs, alias collisions and runtime asset references. Use fresh provider evidence separately when checking whether an individual image or field is current.

The 5 December reliability acceptance at `31a5440` rendered all 8,344 eligible documents locally. All 26 sampled production routes passed. The independent monitor covers three rotating public game pages per run with an eight-second request limit per page. It checks rendered HTML and canonical URLs, and reads the latest durable maintenance receipts in a read-only transaction. It runs directly on GitHub without a dispatcher claim. The `CATALOGUE_HOSTED_HEALTH_CHECK` setting must be `true`. The earlier native run skipped the freshness job. [Skipped job](https://github.com/Yogesh-VG0/VerdictGames/actions/runs/47495887398)

On 5 December the automatic portrait rotation published exact Steam portraits for Darksiders II Deathinitive Edition and Pathologic Classic HD. The public static documents, fresh game-detail API responses and certified D1 detail and card records agreed on each portrait. Privileged admin acceptance is pending an existing administrator session.

For a verified Steam portrait repair, the repository owner can run **Catalogue publication** on `main` with mode `apply` and one exact `portrait_slug`. The existing signed workflow checks the game’s Steam mapping, source artwork, visibility, write budget and active release before replacing the public cover and its index projections.

For an existing route with a reviewed presentation correction, use one exact `presentation_slug` with the same protected mode. The signed release regenerates the existing documents after comparing the approved change with the public catalogue and the current authoritative record. It preserves the published URLs, source rows, indexes and sitemap.
