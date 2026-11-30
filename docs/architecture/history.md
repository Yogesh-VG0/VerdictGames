# Development history

[Technical reference](../../DOCUMENTATION.md) · [Architecture decisions](decisions.md) · [Engineering evidence](../performance/evidence.md)

This history follows the released code lineage through `a36149bc`. A commit can establish the presence of code. Production verification, applied DDL and a switched runtime are separate events.

## March 2026 — foundation, catalogue and accounts

- **3 March.** Next.js scaffold, public pages, Supabase-backed catalogue and provider integrations formed the first usable app. The initial feature commit recorded a 385-game seed, auto-discovery and animated UI. Game review and discovery surfaces grew from simple score and provider metadata into distinct public server and client paths. Vercel hosted the application while early scheduled work moved to a Heroku configuration. [Scaffold](https://github.com/Yogesh-VG0/VerdictGames/commit/3c6600e) · [Initial product](https://github.com/Yogesh-VG0/VerdictGames/commit/c8fa2c6) · [Early hosting](https://github.com/Yogesh-VG0/VerdictGames/commit/ab8b472)
- **3–8 March.** Steam trending, IGDB signals, news and achievements joined the original discovery paths. Light theme, adaptive logo, responsive navigation and initial search/metadata work followed. Auth, linked profiles, personal libraries, community ratings and review participation introduced ownership and RLS. Optional Google/Discord OAuth returned under the Auth design. [Multi-source and SEO](https://github.com/Yogesh-VG0/VerdictGames/commit/66f5759) · [Account features](https://github.com/Yogesh-VG0/VerdictGames/commit/b321a5f) · [OAuth](https://github.com/Yogesh-VG0/VerdictGames/commit/d60f521)
- **17–23 March.** Introduced freshness-aware discovery, three-layer search, GX fallback, editorial overrides and verified slug resolution. Homepage rails, hero layout, platform controls, profile and admin tools were revised. Explore began as distinct curated/discovery lists. Browse moved through standalone and search routes before its current Explore home. [Freshness and search](https://github.com/Yogesh-VG0/VerdictGames/commit/37cbac1) · [Homepage UX](https://github.com/Yogesh-VG0/VerdictGames/commit/482bea6) · [Explore](https://github.com/Yogesh-VG0/VerdictGames/commit/29633b2)
- **24–31 March.** Wilson/critic/confidence scoring supplanted the single-source waterfall for calibrated public verdicts, with legacy fallback for pre-backfill rows. RLS hardening, verified Android/iOS listings, scheduler logging and advisory locks moved provider work out of hot paths. SEO expanded canonical, pagination and metadata handling. The scheduler-only deployment model retained direct PostgreSQL jobs and bounded Vercel HTTP routes. These first-generation plans evolved into current native Actions ownership. [Scheduler staging](https://github.com/Yogesh-VG0/VerdictGames/commit/1d21cce) · [RLS hardening](https://github.com/Yogesh-VG0/VerdictGames/commit/23ca5e0) · [Public client boundary](https://github.com/Yogesh-VG0/VerdictGames/commit/6fe2d5a) · [Score migration](../../supabase/migrations/015_verdict_scoring.sql)

## April–September 2026 — durable operations and failure containment

- **April.** Runtime sitemap generation removed build dependence on a live wide catalogue read. Hot homepage paths gained partial indexes and bounded momentum refresh. Auth recovery and name integrity were tightened and Steam excerpt sourcing constrained. Rate limiting and separate reader/service responsibilities carried forward. [Runtime XML](https://github.com/Yogesh-VG0/VerdictGames/commit/b862059) · [Homepage performance](https://github.com/Yogesh-VG0/VerdictGames/commit/e9c0f9e) · [Auth recovery](https://github.com/Yogesh-VG0/VerdictGames/commit/b02d6b3)
- **July–September.** Restored scheduled maintenance and provider freshness, recorded player-observation freshness separately from metadata, and handled upstream/DB outages explicitly. Scheduler runs fail when database access fails instead of reporting misleading successes. Added Related Games filters/indexes for bounded pools. [July maintenance](https://github.com/Yogesh-VG0/VerdictGames/commit/3f63fb9) · [RAWG deferral](https://github.com/Yogesh-VG0/VerdictGames/commit/e09604d) · [DB outage](https://github.com/Yogesh-VG0/VerdictGames/commit/d0c10c7) · [Run outcome](https://github.com/Yogesh-VG0/VerdictGames/commit/5465101)

## November 10–24 — Signal, privacy, search and reliability

- **10–15 November.** Initial incident audit documented scope, DB/Auth restrictions, private and public response cache policy, image/animation burden and SEO behavior. A build timeout led to an explicit sitemap route and keyset pagination. Public lists rendered with canonical nonexistence responses. Build-time GX network work moved to runtime. [Incident audit](../archive/audits/2026-11-10/REMEDIATION.md) · [Sitemap incident](../archive/audits/2026-11-11/SITEMAP_BUILD_FIX.md)
- **14–20 November.** Signal introduced the current art-led responsive layout, navigation and limited motion. Real viewport and theme tests verified focus and responsive behavior. Public data models, RLS, owner-only library details, protected Auth code/recovery, and Explore/ranking eligibility were refined over PRs #6, #11–#13. Compact SQL ranking uses selected IDs, eligibility rules and caller visibility. Release and provisional semantics began to rely on verified full dates and evidence. [Signal](../archive/audits/2026-11-14/SIGNAL_IMPLEMENTATION.md) · [Product refinement ledger](../audits/2026-11-15/PRODUCT_REFINEMENT.md)
- **21–24 November.** Minimized repeated homepage and studio directory work, improved curated relevance, made admin deletion atomic and set bounded release windows and maintenance checks. Recent work was validated with targeted native plans, synthetic security tests and restricted preview evidence. Production maintenance ownership remained independent of code changes.

## November 25–29 — resource limits and staged hybrid design

- PR #26 and #27 corrected the catalogue release/edition, calendar, curated and price evidence. PR #28 consolidated rendering payload and caching, Related Games and SEO work, extending revalidation on selected stable routes. Long-tail cache and rolling Hobby quota remained constraints.
- PR #29 stayed open as the durable sitemap acceptance record. Related Games, payload, developer snapshots and timestamp variants received independent checks. Their implementation lineage later diverged from the independent PR outcomes.
- OpenNext, R2 and archive-backed D1 trials tested possible public offload. CPU, serving cost, stable alias ownership, user/privacy parity and lossless withdrawals guided the selected prepared Static Assets/D1 design. Public exports and Worker rehearsal receipts helped set budgets but supplied no current generation certification.
- PR #35 added the exclusive future-slot scheduler plan. PR #36 integrated the release candidate. PRs #38–#42 tightened calendar sizing/coverage, reuse and readiness. PRs #43–#51 added staged capture, shared hydration, IGDB evidence, import identity, guard routing, native capped trials, developer snapshots, coalescing and sustained pressure checks.

## November 30 — capture qualification and live GX offload

- PRs #52–#56 integrated the catalogue/recovery tools and qualified exact XML writes, bounded snapshots and normalized Worker paths. A fresh Tokyo Nano rehearsal and bounded live export recorded constraints and safe aborts. Neither became a production migration or complete recovery point.
- PRs #57–#60 added encrypted paced capture, scalar UUID placement validation, paired tier pilot and statement-level outbox batching. The original isolated guard overhead and batch WAL deltas remain separate measurements. The source guard, current generation, D1 write/route ownership and durable sitemap require independent acceptance.
- PRs #61–#62 live: route two GX feeds through Data Cache, retain outage fallback, and renew its independent copy on valid fills. Warm Data Cache hits avoid PostgreSQL on this path. Production-wide savings remain unmeasured.
- **Open:** Live readiness for source work, verified current capture and inventory, D1/Worker/withdrawal parity, durable sitemap publication, current IGDB and curated evidence, and any external scheduler plan. [Current production status](../../DOCUMENTATION.md#production-status) · [Engineering decisions](decisions.md)

## Pull request ledger

The ledger records all PRs through #62. Merged is a Git state. Historic proof, code shipped through another PR, hosted deployment and activation can differ.

| PR | Recorded change | Git state | Merge commit |
| --- | --- | --- | --- |
| [#1](https://github.com/Yogesh-VG0/VerdictGames/pull/1) | Install Vercel Web Analytics in Next.js | Merged | [21eb775](https://github.com/Yogesh-VG0/VerdictGames/commit/21eb7755d4377841d95e039e115173ba0d0b2b39) |
| [#2](https://github.com/Yogesh-VG0/VerdictGames/pull/2) | Add Vercel Speed Insights to Next.js | Merged | [7b14117](https://github.com/Yogesh-VG0/VerdictGames/commit/7b14117afe0173f254a8b91a3a09496241906412) |
| [#3](https://github.com/Yogesh-VG0/VerdictGames/pull/3) | Install Vercel Speed Insights Configuration | Closed | — |
| [#4](https://github.com/Yogesh-VG0/VerdictGames/pull/4) | Install Vercel Web Analytics | Closed | — |
| [#5](https://github.com/Yogesh-VG0/VerdictGames/pull/5) | Install Vercel Web Analytics | Closed | — |
| [#6](https://github.com/Yogesh-VG0/VerdictGames/pull/6) | Release Signal UX with reliable catalogue queries and private account isolation | Merged | [322f476](https://github.com/Yogesh-VG0/VerdictGames/commit/322f47609a7e2735085894f6f86a633147c9cd54) |
| [#7](https://github.com/Yogesh-VG0/VerdictGames/pull/7) | chore(deps): bump actions/setup-node from 7.0.0 to 7.1.0 | Closed | — |
| [#8](https://github.com/Yogesh-VG0/VerdictGames/pull/8) | chore(deps): bump @supabase/ssr from 0.9.0 to 0.12.7 in the compatible-updates group | Closed | — |
| [#9](https://github.com/Yogesh-VG0/VerdictGames/pull/9) | chore(deps): bump @vercel/analytics from 1.6.1 to 2.0.1 | Closed | — |
| [#10](https://github.com/Yogesh-VG0/VerdictGames/pull/10) | chore(deps-dev): bump vitest from 4.1.12 to 5.1.1 | Closed | — |
| [#11](https://github.com/Yogesh-VG0/VerdictGames/pull/11) | Refine catalogue rankings, Browse reliability and email verification | Merged | [63ccf19](https://github.com/Yogesh-VG0/VerdictGames/commit/63ccf193dbaf8927765d02fee6bbd7f9684703e1) |
| [#12](https://github.com/Yogesh-VG0/VerdictGames/pull/12) | Fix catalogue release views and code-only email flows | Merged | [b56a51b](https://github.com/Yogesh-VG0/VerdictGames/commit/b56a51b2b9c0d3cffef6e9fe87ba52d3655e16ac) |
| [#13](https://github.com/Yogesh-VG0/VerdictGames/pull/13) | Fix catalogue lifecycle, score evidence and discovery content | Merged | [aeceb4f](https://github.com/Yogesh-VG0/VerdictGames/commit/aeceb4fbed84dad8cc0d2eee3080963266ce1b21) |
| [#14](https://github.com/Yogesh-VG0/VerdictGames/pull/14) | Reduce maintenance writes and reuse homepage rail caches | Merged | [f279583](https://github.com/Yogesh-VG0/VerdictGames/commit/f279583dc060898f9e9371f84ac22b8a3ec4268e) |
| [#15](https://github.com/Yogesh-VG0/VerdictGames/pull/15) | Improve homepage and editorial content relevance | Merged | [e518e15](https://github.com/Yogesh-VG0/VerdictGames/commit/e518e1528699905a026089a72f3905a013112b13) |
| [#16](https://github.com/Yogesh-VG0/VerdictGames/pull/16) | Reuse the public developer directory cache across hubs | Merged | [2df8c68](https://github.com/Yogesh-VG0/VerdictGames/commit/2df8c68b19f33939381c77d6a4c4bbd8b04da8be) |
| [#17](https://github.com/Yogesh-VG0/VerdictGames/pull/17) | Refine homepage release evidence and optional discovery | Closed | — |
| [#18](https://github.com/Yogesh-VG0/VerdictGames/pull/18) | Refine verification code UI and admin dashboard reads | Merged | [8b7634b](https://github.com/Yogesh-VG0/VerdictGames/commit/8b7634bb625fd30663d5412f2a077eda180e396e) |
| [#19](https://github.com/Yogesh-VG0/VerdictGames/pull/19) | chore(deps): bump the compatible-updates group across 1 directory with 4 updates | Closed | — |
| [#20](https://github.com/Yogesh-VG0/VerdictGames/pull/20) | Align game detail slug and public fetch deadlines | Merged | [e2ad55c](https://github.com/Yogesh-VG0/VerdictGames/commit/e2ad55c28506dcc41785e8c72af338a046c15c91) |
| [#21](https://github.com/Yogesh-VG0/VerdictGames/pull/21) | Evaluate Tokyo placement for Vercel Functions | Closed | — |
| [#22](https://github.com/Yogesh-VG0/VerdictGames/pull/22) | Trim developer catalogue read payloads | Closed | — |
| [#23](https://github.com/Yogesh-VG0/VerdictGames/pull/23) | Make admin game deletion atomic | Merged | [0182bb7](https://github.com/Yogesh-VG0/VerdictGames/commit/0182bb7b91d8e4ab6d75d875f6af6a56ee074d7b) |
| [#24](https://github.com/Yogesh-VG0/VerdictGames/pull/24) | Consolidate homepage fixes and stage essential catalogue maintenance | Merged | [d1dbe58](https://github.com/Yogesh-VG0/VerdictGames/commit/d1dbe5896f13e79fa6486d9b732766bc5794a9dc) |
| [#25](https://github.com/Yogesh-VG0/VerdictGames/pull/25) | Complete bounded catalogue maintenance automation | Merged | [cf06d0e](https://github.com/Yogesh-VG0/VerdictGames/commit/cf06d0eacb07f331bae9c3f9f282b78493ee1d23) |
| [#26](https://github.com/Yogesh-VG0/VerdictGames/pull/26) | Stabilize browsing, game discovery, and curated publication | Merged | [af9f064](https://github.com/Yogesh-VG0/VerdictGames/commit/af9f064cbcfe2168f5ced4d70719293876036034) |
| [#27](https://github.com/Yogesh-VG0/VerdictGames/pull/27) | Complete VerdictGames catalogue acceptance corrections | Merged | [2b3ccd4](https://github.com/Yogesh-VG0/VerdictGames/commit/2b3ccd402ce630ad1ad4795a3fce01cdc9e7352f) |
| [#28](https://github.com/Yogesh-VG0/VerdictGames/pull/28) | Release consolidated catalogue, performance and SEO corrections | Merged | [e93cbfc](https://github.com/Yogesh-VG0/VerdictGames/commit/e93cbfc22d1eca7ec94e31819d8ed02173b23267) |
| [#29](https://github.com/Yogesh-VG0/VerdictGames/pull/29) | Publish the catalogue sitemap from a durable snapshot | Open | — |
| [#30](https://github.com/Yogesh-VG0/VerdictGames/pull/30) | Reduce Related Games catalogue reads | Closed | — |
| [#31](https://github.com/Yogesh-VG0/VerdictGames/pull/31) | Reduce public detail query and render payloads | Closed | — |
| [#32](https://github.com/Yogesh-VG0/VerdictGames/pull/32) | Read developer aliases from a validated directory snapshot | Closed | — |
| [#33](https://github.com/Yogesh-VG0/VerdictGames/pull/33) | Remove the visible homepage snapshot timestamp | Closed | — |
| [#34](https://github.com/Yogesh-VG0/VerdictGames/pull/34) | Consolidate discovery and catalogue reliability refinements | Closed | — |
| [#35](https://github.com/Yogesh-VG0/VerdictGames/pull/35) | Prepare exclusive maintenance scheduler handoff | Merged | [1500442](https://github.com/Yogesh-VG0/VerdictGames/commit/15004422832ce3512bacd16328b882493ebce35b) |
| [#36](https://github.com/Yogesh-VG0/VerdictGames/pull/36) | Integrate the Verdict Games release candidate | Merged | [38dcd2a](https://github.com/Yogesh-VG0/VerdictGames/commit/38dcd2a36d192eee5e269f3893d0550a138f8ada) |
| [#37](https://github.com/Yogesh-VG0/VerdictGames/pull/37) | Install Vercel Web Analytics integration | Closed | — |
| [#38](https://github.com/Yogesh-VG0/VerdictGames/pull/38) | Align Discover cards and preserve partial calendar results | Merged | [d2221c0](https://github.com/Yogesh-VG0/VerdictGames/commit/d2221c032e1d0aedae31486c3c0912ce76f4b084) |
| [#39](https://github.com/Yogesh-VG0/VerdictGames/pull/39) | Correct Discover card stretching and calendar month coverage | Merged | [9fee692](https://github.com/Yogesh-VG0/VerdictGames/commit/9fee69262be4ad6a9d10550465ae0f76bb81a032) |
| [#40](https://github.com/Yogesh-VG0/VerdictGames/pull/40) | Reuse Browse rankings and refresh Trending results on time | Merged | [364e411](https://github.com/Yogesh-VG0/VerdictGames/commit/364e41167b7fa552ca6837a4ce35ef1bd32ca3c7) |
| [#41](https://github.com/Yogesh-VG0/VerdictGames/pull/41) | Gate optional maintenance recovery on verified host pressure | Merged | [4dc5326](https://github.com/Yogesh-VG0/VerdictGames/commit/4dc53269a89fcf5bc6c01b005262f73cbdabc8bd) |
| [#42](https://github.com/Yogesh-VG0/VerdictGames/pull/42) | Require sustained Supabase recovery and coalesce sitemap scans | Merged | [24d993b](https://github.com/Yogesh-VG0/VerdictGames/commit/24d993b7a7572fd53987e8d9253e9f1340934af4) |
| [#43](https://github.com/Yogesh-VG0/VerdictGames/pull/43) | Capture catalogue mutations and publish a fenced incremental sitemap | Merged | [4515b69](https://github.com/Yogesh-VG0/VerdictGames/commit/4515b693f69e860e50888d94b9b03aa38766b4f4) |
| [#44](https://github.com/Yogesh-VG0/VerdictGames/pull/44) | Reuse public card hydration across equivalent ranked pages | Merged | [9c100b4](https://github.com/Yogesh-VG0/VerdictGames/commit/9c100b4777c309d03f3f37d171a194cdde229737) |
| [#45](https://github.com/Yogesh-VG0/VerdictGames/pull/45) | Share game API reads and collect weekly IGDB evidence | Merged | [1a15781](https://github.com/Yogesh-VG0/VerdictGames/commit/1a15781eb46cb2c17aa2d5db92f81be84b450a89) |
| [#46](https://github.com/Yogesh-VG0/VerdictGames/pull/46) | Validate bulk import identities before writing catalogue records | Merged | [a423838](https://github.com/Yogesh-VG0/VerdictGames/commit/a423838aebd8c36564678533c7093f142ad90ae6) |
| [#47](https://github.com/Yogesh-VG0/VerdictGames/pull/47) | Consolidate guarded catalogue writers | Merged | [06e354a](https://github.com/Yogesh-VG0/VerdictGames/commit/06e354a101648bcc6d030c5290fd77788e6af17e) |
| [#48](https://github.com/Yogesh-VG0/VerdictGames/pull/48) | Bound two native hourly Steam recovery slots | Merged | [730d19d](https://github.com/Yogesh-VG0/VerdictGames/commit/730d19d892cf39c227659fe47d70e8cec0e2e186) |
| [#49](https://github.com/Yogesh-VG0/VerdictGames/pull/49) | Reduce redundant catalogue reads and prepare bounded Steam writes | Merged | [190a75b](https://github.com/Yogesh-VG0/VerdictGames/commit/190a75b22ad4508074fc6f71ac8f2f15ccde6861) |
| [#50](https://github.com/Yogesh-VG0/VerdictGames/pull/50) | Coalesce overlapping public catalogue requests | Merged | [aab72b6](https://github.com/Yogesh-VG0/VerdictGames/commit/aab72b68f49cd1073d46f0bdaea334519bf187b9) |
| [#51](https://github.com/Yogesh-VG0/VerdictGames/pull/51) | Use window-specific Disk I/O Balance for maintenance readiness | Merged | [a1cc7cb](https://github.com/Yogesh-VG0/VerdictGames/commit/a1cc7cb0fbef46ffb6fd2cc7193cf90e026f34ff) |
| [#52](https://github.com/Yogesh-VG0/VerdictGames/pull/52) | Integrate certified catalogue publication and recovery tooling | Merged | [367a5be](https://github.com/Yogesh-VG0/VerdictGames/commit/367a5beb9e9f73f2a8773894b214068f1c0b6140) |
| [#53](https://github.com/Yogesh-VG0/VerdictGames/pull/53) | Fix sitemap PostgreSQL array binding | Merged | [d5e9592](https://github.com/Yogesh-VG0/VerdictGames/commit/d5e95928d1b48cd3c0099538467c7665ff2b2277) |
| [#54](https://github.com/Yogesh-VG0/VerdictGames/pull/54) | Bound catalogue source reads and recovery exports | Merged | [81adb02](https://github.com/Yogesh-VG0/VerdictGames/commit/81adb023a056a24503f9fec9490eea4fc769be7a) |
| [#55](https://github.com/Yogesh-VG0/VerdictGames/pull/55) | Reject repeated host telemetry and qualify paced recovery snapshots | Merged | [bfe8d4e](https://github.com/Yogesh-VG0/VerdictGames/commit/bfe8d4e50ea7e6cf7bac2122b8a1d19f31460ead) |
| [#56](https://github.com/Yogesh-VG0/VerdictGames/pull/56) | Enforce catalogue withdrawal checks for encoded paths | Merged | [9ef4e77](https://github.com/Yogesh-VG0/VerdictGames/commit/9ef4e77e6d3009618a00d080b627a785a0f4d467) |
| [#57](https://github.com/Yogesh-VG0/VerdictGames/pull/57) | Add bounded, resumable public catalogue capture | Merged | [c889f53](https://github.com/Yogesh-VG0/VerdictGames/commit/c889f534b9fd7f89606540e71b52b8d4c8f143fa) |
| [#58](https://github.com/Yogesh-VG0/VerdictGames/pull/58) | Fix authoritative curated placement UUID binding | Merged | [0e79a91](https://github.com/Yogesh-VG0/VerdictGames/commit/0e79a911fce7a84fca87e7454048a5da0bda7e82) |
| [#59](https://github.com/Yogesh-VG0/VerdictGames/pull/59) | Add bounded paired catalogue capture pilot | Merged | [953ebeb](https://github.com/Yogesh-VG0/VerdictGames/commit/953ebeb46c5535a895940cf54c21051e9eaed25a) |
| [#60](https://github.com/Yogesh-VG0/VerdictGames/pull/60) | Batch catalogue outbox writes for player activity | Merged | [ca51af8](https://github.com/Yogesh-VG0/VerdictGames/commit/ca51af88cff63639e55a960a6051aa182c982f50) |
| [#61](https://github.com/Yogesh-VG0/VerdictGames/pull/61) | Offload public GX news from PostgreSQL | Merged | [0dd095d](https://github.com/Yogesh-VG0/VerdictGames/commit/0dd095daf49789814a47204d61fdf873460fa2b8) |
| [#62](https://github.com/Yogesh-VG0/VerdictGames/pull/62) | Keep public GX news outage backups current | Merged | [a36149b](https://github.com/Yogesh-VG0/VerdictGames/commit/a36149bc6e3bf62773874719ee80c53e146e1d97) |
