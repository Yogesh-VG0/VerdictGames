# Verdict Games offline catalogue cutover

The original offline baseline was `d3bd2b1`. The 2 December scoped release used a verified writer freeze and the existing complete D1 archive. Vercel and Supabase retain Auth, private transactions and public routes outside the release scope. [Current production status](../../DOCUMENTATION.md#production-status)

## Scoped production release

The scoped reconciliation updated 417 game records and inserted one in 17 batches. Readback confirmed all 418 changed records. The certified asset set covers 11,544 game and developer URLs. The 13 excluded games stayed denied during public-route and incumbent fallback checks. The community sitemap child remains on Vercel. [Sitemap](https://www.verdict.games/sitemap.xml) · [PR #29](https://github.com/Yogesh-VG0/VerdictGames/pull/29)

The active scope expires at 00:00 UTC on 12 December 2026. Its hosted fallback can use the protected Vercel route for a previously certified page when the same visibility certificate still passes. Revoked or uncertified content stays closed. This recovers serving at expiry and leaves recurring catalogue publication to a separate acceptance step. [Hosted fallback](../../ops/catalogue/edge/scoped-expiry-fallback.mjs)

The hosted publisher accepts a signed candidate for an expiry renewal or a new certified generation. It checks the current source, provider version hash, asset and sitemap digests, Vercel routing, and the live D1 visibility fence. It spends from an account-wide D1 allowance and records one durable claim per incumbent Worker version. Acceptance requires fresh production checks and a persisted receipt. [Hosted workflow](../../.github/workflows/catalogue-publication.yml) · [Publisher](../../ops/catalogue/publication/hosted-publication.mjs)

Search, Browse, Compare and rankings stay on Vercel until current projections pass their own parity and metering checks. The source retains historical observations during the handoff, and the incumbent hosted job remains the only player writer. [Retention change](https://github.com/Yogesh-VG0/VerdictGames/pull/72)

### Reuse and source authority

| Input | Reuse boundary |
| --- | --- |
| UUIDs, canonical slugs, aliases, public title and studio names, genres, tags, curated membership, verified stores and withdrawal eligibility | Reuse the approved scoped identity and visibility checkpoint while its source restrictions and certificate still verify. Derive FTS tokens, canonical paths and sitemap membership from these inputs. |
| Static assets, responsive layouts, existing index schemas and previous ordering rows | Reuse the supported builders, fixtures and current asset hashes. The archived ordering rows establish the incremental baseline. Changed ordering evidence and ordinal shifts require readback before activation. |
| Platform, monetization, release date and status, cover and media selection, franchise and description | Reuse exact reviewed fields for scoped snapshots. Fresh provider-derived values may be proposed by matching the recorded external identity. The source still decides editorial overrides, current canonical metadata and what the existing public app returns. |
| Verdict and rank inputs | Preserve authoritative site review aggregates and editorial overrides. Recalculate provider-derived scores, confidence, release eligibility and ranks from validated inputs with the existing scoring and ordering rules. Keep the last verified value or mark it unavailable when fresh evidence is missing. |
| Activity and observation continuity | Preserve UUIDs, exact timestamps, counts and measured zeroes. Use the R4 restore for its historical cutoff. Later ranges require current-source coverage and an exclusive writer boundary. Current `current_players`, `players_updated_at`, `momentum` and `trending` have independent freshness requirements. |
| Durable provider snapshots | Upcoming, RAWG community rankings and calendar snapshots can cover their documented cohorts while source identity, expiry and visibility pass. They do not establish full-catalogue rank inputs, editorial choices or exact observation history. |

The 1 December partial snapshot contains 36,000 resource-qualified observation rows. Comparison against the R4 UUID recovery matched all 26,417 overlapping eligible observations. It also found 9,542 eligible post-R4 observations for later revalidation. The partial snapshot does not seal the missing ranges or establish current writer continuity.

Since D1 writes can arrive in account analytics after a batch completes, the publication budget holds a conservative allowance per batch in addition to a fresh account-wide usage readback. The hosted publisher can admit up to 95,000 account-wide writes per UTC day, leaving at least 5,000 of the Free allowance for recovery and other production writes. Holds include their own write and are charged in addition to reported usage. A transport failure requires batch readback before retrying. [Write admission](../../ops/catalogue/publication/publication-write-budget.mjs)

### Recovering the remaining authoritative fields

1. Start from the sealed scoped inventory, accepted archive and active deny list. Build the smallest missing-field list against the exact accepted Search, Browse, Compare and Explore projections. Partition it by stable UUID with the current indexed keyset and keep each completed range tied to the same verified source fence. Retain valid metadata, identity and title tokens from the existing projection.
2. Recover missing site review aggregates, visibility and editorial decisions using only the applicable indexed source ranges. Carry forward verified provider mappings, and use exact-ID Steam, RAWG and IGDB evidence to recompute replaceable values. Retain release date precision and the distinction between an announced release and a verified launch. Resource-qualified recovery ranges remain available as evidence for the fields they covered.
3. Collect Steam player counts from exact current responses. A confirmed zero is a measurement. A failed response gives no observation. Reconcile prior history separately by observation UUID, game UUID, exact UTC timestamp and count. Fresh collection requires a reviewed boundary that fences all incumbent writers and puts new observations strictly after the boundary. Keep prior candidates and source rows recoverable until their coverage is verified. [History reconciliation](../../ops/catalogue/publication/reconcile-player-history.mjs)
4. Generate the Search and Browse delta against the accepted physical keys. The planner retains existing row keys where that preserves the exact order, and keeps FTS and facet rows when only card evidence changes. Validate exact output and all supported sorts in an isolated generation and meter the actual proposed D1 batches before applying them. Change cursors with the generation. Publish only the surfaces whose input coverage and parity pass. [Index delta](../../ops/catalogue/publication/plan-index-delta.mjs)

The local 2 December comparison used 8,342 archived games and the 8,343-game scoped draft. Sparse and dense keys produced the same ordered evidence. The draft still required 6,782 existing FTS entries to be replaced and 8,342 Browse ordering rows to be updated under either strategy. Ranking and live activity in this draft are incomplete, so the comparison provides an ordering check without a production write estimate.

### Hosted publication intake and recovery

1. Build and inspect the existing compact export, keep sensitive source and withdrawal evidence private, and pass the settings, source inventory, visibility state and asset hashes to `prepare-hosted-publication.mjs stamp`. Upload the resulting Worker-first asset set through the existing version upload path. Record Cloudflare's exact version ID and script ETag after protected acceptance. Prepare the current source seal using the restricted source reader and the verified source-control tuple digest at the sealed cutoff.
2. For an expiry-only candidate, preserve generation, source projection, deny controls, asset and sitemap digests, and routing. Start between 90 and 15 minutes before expiry and add up to seven days. For a new generation, use the signed generation plan, exact D1 receipt and optional bounded distribution. The publisher switches the Worker before activating the new certificate so uncertified assets stay closed. A pending withdrawal or source mutation prevents activation.
3. Provision the queue, transition journal and write-hold tables on the existing visibility D1 binding. Use the `catalogue-publication` GitHub environment restricted to `main`. The `verify` mode can check the empty-queue provider configuration with an account-owned token limited to D1 Read, Workers Scripts Read, Account Analytics Read and Billing Read. Candidate verification adds the project routing credential, restricted TLS source reader and signing key. Use distinct write permissions only for activation. The hosted quota reader checks the complete account subscription list and denies unknown active products. Verify the mode with the production gate closed before enabling `CATALOGUE_PUBLISHER_ENABLED`.
4. Use `prepare-hosted-publication.mjs seal` and `enqueue` with the accepted private candidate. The signed queue and durable claim prevent concurrent transitions from the same incumbent. A successful scheduled player job can invoke the publisher through the repository-only App. The workflow rechecks public game/developer pages, alternate denial paths and exact sitemap bytes before recording acceptance. A lost promotion response is reconciled by reading the exact live Worker and certificate. If a new certificate has not committed, the previous Worker can be restored only while that previous certificate is still current and denials still pass. Leave ambiguous claims closed until provider readback resolves them.

The hosted entry point requires the protected credentials, queue schema, accepted staged successor and a current source seal before it can activate. The existing hosted expiry fallback remains available while those checks are prepared.

### Protected publisher setup

In the repository's `catalogue-publication` GitHub environment, keep the main-only deployment policy. Set the following environment secrets with values from their provider or the protected operator store.

| Secret | Scope |
| --- | --- |
| `CATALOGUE_PUBLISHER_CONFIG` | Existing Cloudflare account, exact Worker, both D1 bindings, Workers Free product, allowed account subscriptions, Worker origin, pinned source project and TLS endpoint, and the Vercel project and installation identifiers. |
| `CATALOGUE_PUBLISHER_CF_READ_TOKEN` | Account Analytics Read, Billing Read, D1 Read and Workers Scripts Read on the Verdict Games Cloudflare account. |
| `CATALOGUE_PUBLISHER_SOURCE_URL` and `CATALOGUE_PUBLISHER_SOURCE_CA` | Verified TLS address and CA for the dedicated catalogue publisher probe or projection reader. |
| `CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET` | Client secret for a private Vercel integration installed on the Verdict Games project only. Use Deployments Read and Projects Read with the default Integration Configuration Read. Pin `vercelIntegrationId`, `vercelInstallationId` and `vercelTeamId` in the configuration. The workflow mints an installation token per run and checks project and permission scope before verifying production aliases. |
| `CATALOGUE_PUBLISHER_SIGNING_KEY` | Base64-encoded 32 random bytes, shared only with the protected candidate signer. |
| `CATALOGUE_PUBLISHER_D1_WRITE_TOKEN` and `CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN` | Separate account-scoped D1 and Workers Scripts edit credentials. |

The repository owner can run `Catalogue publication` on `main` with `verify-config` while the production enable flag is off. This verifies the restricted TLS source connection, source controls, visibility certificate and free-plan quota. Vercel must resolve both production aliases to the same Ready production deployment in the pinned project. The publisher uses the direct origin returned by Vercel. Existing values for `incumbentRoutingVersion` and `vercelOrigin` are ignored.

Use `verify-staged` to check an inactive renewal version with its reviewed `staged_release` receipt. Supply only `workerVersion`, `workerContentEtag`, `generation`, `assetSha256`, `sitemapSha256`, `expiresAt` in epoch milliseconds and `epoch`. The hosted job checks the Worker-first binding, live certificate, live sitemap bytes and production routing without uploading, signing or promoting a release. Promotion still requires a sealed source, signed candidate and its approved time window.

Use `verify-provider-evidence` to sample Steam activity and supporting RAWG and IGDB evidence for a bounded cohort on the existing D1 catalogue. The hosted job checks the deny inventory and current certificate before and after the requests. Its receipt contains coverage counts. It requires the existing provider credentials for RAWG and IGDB, no Supabase connection, and no D1 write credential.

The first scheduled renewal can start from a reviewed `CATALOGUE_BOOTSTRAP_RENEWAL_INTENT` in the protected environment. It binds the incumbent and staged versions, unchanged assets and sitemap, the sealed source projection and control digest, and private visible and denied route canaries. Run `verify-renewal-intent` first. It checks production and the exact inactive version without queueing a candidate. Once approved, set both `CATALOGUE_PUBLISHER_ENABLED` and `CATALOGUE_BOOTSTRAP_RENEWAL` for the trusted scheduler. The eligible slot resolves the current Vercel release, rechecks all evidence, signs the candidate and fills an empty queue before the normal transition. A stale intent or occupied queue cannot replace a signed release. Remove the bootstrap flag after first acceptance and use the recurring renewal policy for subsequent releases.

The [publisher probe installer](../../ops/catalogue/publication/catalogue-publisher-probe.sql) creates a one-connection, metadata-only role with login closed. It aborts if effective public grants would let the role access application data or call privileged application functions. Verify the exact role and enroll its password through the protected operator mechanism before enabling login and storing the TLS connection in GitHub. Leave the retired capture role dormant.

### Transfer player observation ownership

The hourly D1 writer uses the existing hosted scheduler and its exclusive UTC slot claim. Before enabling it, prepare the two player tables on the existing D1 catalogue and verify the recovery bookmark. Install the [source writer fence](../../ops/catalogue/publication/fence-incumbent-player-writer.sql) with the normal short lock and transaction limits after the incumbent job drains. The fence retains the original history and blocks changes to only the source observation table and the four activity fields. The restricted publisher probe reads the cutoff and exact trigger digest from the system catalogue. Store that readback as `CATALOGUE_EDGE_PLAYER_FENCE` in the protected environment before setting `CATALOGUE_EDGE_PLAYER_WRITER`.

The first future claimed slot must persist fresh Steam observations and their receipt strictly after the source cutoff. The writer checks the source fence, active visibility certificate, exact Steam mapping and account write hold. Confirmed zeroes are retained. A different source UUID or a second submission from the same slot cannot overwrite an observation. Keep pending history on Supabase for later reconciliation up to the cutoff, preserving original UUIDs and timestamps.

Before source rollback, disable the D1 writer and drain every in-flight slot. Preserve the D1 receipt and latest observation boundary before applying the [scoped source restore](../../ops/catalogue/publication/restore-incumbent-player-writer.sql). Historical files and D1 observations remain available for reconciliation after ownership returns to Supabase. Treat creation of the fence, the hosted slot and the source restore as separate checks.

Use `seal-generation` to prepare a signed new generation from the reconciled plan, sealed source, inspected asset directory, staged Worker and exact D1 receipt. The command checks the visibility epoch and deny inventory and verifies that the served sitemap matches the inspected export. Fresh authoritative source evidence remains required for changed fields. The existing candidate queue and hosted application enforce the budget and recheck the source at activation.

Recurring expiry-only preparation runs with `CATALOGUE_AUTO_RENEWAL=true` after the first signed release is accepted and the exact upload path has passed hosted acceptance. Starting from a durably accepted frozen-source release, the job rechecks the live source controls, denials, aliases and sitemap before reserving writes. It pins the newly signed renewal to the Ready Vercel deployment that passed those checks. Signed candidates require the same Vercel deployment during preflight and production acceptance. The new Worker version changes one reviewed expiry marker and reuses the accepted assets only when Cloudflare reports consecutive version numbers and exact Worker-first routing. The same job signs, queues and accepts the successor through the existing transition. An intervening upload, an ambiguous staging result or changed source controls leaves the incumbent protected by its existing fallback. A changed-source generation needs new source evidence and staged artifacts.

| Approach | Work required | Decision |
| --- | --- | --- |
| Live capture campaign | Re-enter the guard, qualify sustained capture, run the bridge and outbox, reconcile concurrent mutations and transfer visibility | Superseded for the initial transfer |
| Offline cutover | Freeze writes, export a current public projection, build and check it off-host, then switch serving and writer ownership | Selected |
| Fresh Supabase project | Recreate private schema, RLS, Auth, recovery email and game references, then transfer applications and manage the two active slots | Evaluate after public offload if the incumbent cannot support the remaining private workload |

## Authoritative source

R4 contains 8,342 publicly eligible games and 48,697 observations. Its verified SHA-256 is `8986bf82e07710fca8dbe759689f6f502d73303c7f8722fb2db6dd5754e37e59`. A December 1 production spot check found eight different player counts and nine different update timestamps across 12 archived UUIDs. All 12 sampled UUIDs and slugs matched. The complete changes to UUIDs, metadata, aliases, withdrawals, verified stores and observations need the frozen source.

Preserve current source observation UUIDs alongside timestamps and counts. Historical R4 has timestamps and counts without observation UUIDs. Provider backfills can refresh confirmed identities after acceptance. Recover local UUID ownership, withdrawals and exact observation history from source evidence.

Prefer a provider-supported current snapshot that can be verified and restored off-host. Studio confirms the active Free project has no scheduled backups. Unless a current restorable copy can be obtained through another supported path, use a bounded public-only extraction during the writer freeze. Read explicit columns in indexed keyset pages using one connection, short statements and a fixed elapsed and transfer budget. Abort the window on a read failure or resource regression. The first cutover retains private records and Storage on the incumbent. Verify a current encrypted private recovery copy and Storage objects before replacing or retiring that backend. The earlier aborted full export establishes no current recovery point. [Supabase backups](https://supabase.com/docs/guides/platform/backups)

## Local staging

Restore the frozen copy on a protected loopback PostgreSQL instance. Keep credentials, the freeze evidence and raw snapshot files in private recovery storage. Start the alias inventory from the incumbent redirect map and reconcile any persisted slug owners against current stable UUIDs. Keep retired aliases and withdrawals in the private review. Resolve any conflict in historical slug ownership before publication.

```powershell
node ops/catalogue/publication/read-offline-catalogue.mjs FREEZE-RECEIPT.json EXACT-SOURCE-COMMIT REVIEWED-ALIASES.json PRIVATE-READ-1.json
node ops/catalogue/publication/read-offline-catalogue.mjs FREEZE-RECEIPT.json EXACT-SOURCE-COMMIT REVIEWED-ALIASES.json PRIVATE-READ-2.json
node ops/catalogue/publication/offline-catalogue-staging.mjs VERIFIED-R4.json PRIVATE-READ-1.json PRIVATE-READ-2.json https://www.verdict.games NEW-PRIVATE-STAGING-DIRECTORY
```

The reader takes its connection from `VERDICT_OFFLINE_RESTORE_URL` and accepts explicit loopback addresses. Its 120-second transaction budget applies to the local restore. The staging step compares two sequential projections, calculates the R4 delta, and builds a local SQLite artifact using the D1 serving schema. It produces an alias map, a catalogue sitemap, a private withdrawal review and an observation identity sidecar. The manifest covers local staging. Hosted delivery, visibility and route verification are separate release gates.

The historical local rehearsal indexed 8,342 games, 76,367 facets and 48,697 observations with zero foreign-key violations. It passed detail, developer, search and Browse smoke checks. The catalogue sitemap contained 8,342 game URLs and 3,201 developer URLs. Two separate reads also matched against a small synthetic PostgreSQL 17.12 restore.

### Bounded hosted fallback

After ingress and scheduler readback, the fallback in `read-frozen-catalogue.mjs` opens a temporary PostgreSQL snapshot lease. It holds NOWAIT SHARE locks on the reviewed catalogue relations and writes no source data. This is an additional check on the writer freeze. Verify a reachable ingress rollback before opening the lease. One extraction connection imports that immutable snapshot in short read-only transactions. Each page rechecks the exact holder and table locks. The source host must pass one advancing resource interval before the read and an advancing interval before sealing. This procedure uses no persistent source migration or background capture.

Run `hold FREEZE-RECEIPT.json FREEZE-SHA256 LEASE.json` in a separate terminal, then run `read LEASE.json LEASE-SHA256 ENCRYPTED-DIRECTORY` from a second terminal. Supply the reviewed direct TLS source connection and CA, protected snapshot key and Metrics API credential through the process environment. The private evidence file must record the verified maintenance response, direct API denial, suspended schedulers and reachable restore procedure. The lease lasts at most 15 minutes, with a client release marker immediately after a successful seal. Release failed work promptly on rollback. A reader restart can resume sealed pages only within the same live lease. A new lease uses a new journal.

After release, run `materialize LEASE.json LEASE-SHA256 ENCRYPTED-DIRECTORY REVIEWED-ALIASES.json NEW-PRIVATE-OUTPUT.json` twice, sequentially, for off-host comparison and staging. Keep the raw projections in private storage. This avoids a second production graph scan.

## Production execution scope

1. **Prepare.** Confirm the bounded public snapshot method, recovery route and retention of the incumbent private backend. Save the Vercel release, domain bindings, writer privileges and scheduler ownership. Prepare an inactive D1 destination and reserve quota for import, readback and retry of recoverable transport failures. Preserve the historical D1 archive. Fit the final import and verification into the planned downtime before closing public traffic.
2. **Freeze.** Use the individual Vercel project pause and resume controls if available on the current team, or a protected maintenance deployment. Confirm the HTTP 503 on both production aliases. Supabase Studio exposes the Data API toggle. Use it to block direct REST and GraphQL writes while retaining operator SQL access. Suspend native and external catalogue schedules, provider refreshes, Vercel and Cloudflare jobs and local writers. Verify the Auth and Storage writer paths separately wherever they affect recovery or publication. Prove write denial and let active transactions drain. The source currently has no `cron.job` table. Verify the full writer inventory again during the window. [Vercel project pause and resume](https://vercel.com/docs/projects/managing-projects#pausing-a-project) · [Supabase Data API settings](https://supabase.com/docs/guides/api/securing-your-api#disable-the-data-api)
3. **Capture.** Take the current authoritative public projection while retaining the private dataset on the incumbent. Match two off-host reads, reconcile differences against R4 and bind the snapshot and output digests. Restore the incumbent if the authoritative capture or rollback checks cannot finish safely in the window.
4. **Validate.** Build the verified current D1 generation, static assets and full sitemap. Read back identities, counts, joins, aliases, observation UUIDs, rankings and provider mappings. Apply the deny inventory before enabling traffic. Check that retired paths also stay hidden through old versions, direct origins and cached routes.
5. **Switch.** Stage and test the Worker and Vercel integration on a protected release. The current authoritative DNS is at Name.com and canonical `www` points to Vercel. A Cloudflare route needs traffic to reach Cloudflare. Use a verified Vercel integration if the request budget fits, or use a reviewed DNS change with its rollback. Keep Auth and private application routes on Vercel and Supabase through acceptance.
6. **Transfer ownership.** Assign one public publisher and one player collection writer. Move provider updates and player observations to their accepted destinations before resuming schedules. Keep the incumbent catalogue writers frozen after public ownership moves. Resume essential jobs with one owner and no missed-slot catch-up. Verify a real scheduled run, ordinary use and actual resource consumption.

Rollback disables the new public writer, returns traffic to the known incumbent, applies committed denies to its direct and cached routes, and restores the saved settings. Preserve new player observations and private transactions and reconcile writes from any interval already reopened. Capture, ingress, destination and writer receipts are all required before closing the migration.

## Remaining acceptance

| Surface | Required evidence |
| --- | --- |
| Cloudflare routes, static assets, search, Browse, rankings and Compare | Current hosted D1 identity and visibility readback, canonical and alias parity, all six Browse sorts, request and CPU budgets |
| Durable sitemap renewal | Initial scoped sitemap is live and PR #29 is closed. Hosted publishing still needs a repeatable generation refresh and validation path |
| Player statistics | Stable UUIDs, timestamps, verified zeros, freshness and an exclusive writer with observation-preserving rollback |
| RAWG, IGDB, Calendar, Upcoming and curated lists | Confirm provider identities and provenance against current visible games, then validate quotas and publication ownership |
| Auth, registration, recovery, libraries, ratings and reviews | Email and session checks, two-account denial, stable UUID references and visibility-aware hydration |
| GitHub Actions | An actual scheduled job on the deployed commit, durable claims, one owner and no catch-up |
| Cost and cleanup | Live plans, account-wide usage, resource envelopes and verified recovery before retiring operational paths |

## Supabase capacity and recovery

The hosted inventory showed Verdict Games and ExpenseVision active and the Tokyo rehearsal inactive. Supabase Free permits two active projects across eligible organizations. Its current guide allows Studio resume for up to one year. Verify the exact project restore conditions before any pause. Database backups omit Storage object bytes. [Supabase billing](https://supabase.com/docs/guides/platform/billing-on-supabase) · [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing) · [Database backups](https://supabase.com/docs/guides/platform/backups)

The November 29 ExpenseVision evidence covers 42 restored tables, 17 Storage objects, configuration escrow and encrypted offsite readback. Verify any newer recovery point before relying on that copy. Keep ExpenseVision active during the public migration. If a minimal private replacement becomes necessary, preserve and verify both projects, temporarily pause ExpenseVision, accept the new Verdict Games backend, then pause the old Verdict Games project and resume ExpenseVision within the two-active-project limit. Permanent deletion requires separate explicit approval.

Cloudflare Free allows 100,000 D1 rows written and five million rows read per day, 500 MB per D1 database and 20,000 Static Assets per Worker version. Index updates count toward D1 writes. The verified historical local build is about 64 MiB. Check the live plan, account-wide consumption and projected import before hosted writes. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
