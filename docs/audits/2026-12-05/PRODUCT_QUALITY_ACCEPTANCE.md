# December 5 product quality acceptance

This release starts from production `35cb38d`. The scope is discovery, presentation and product data quality. The publication authority, visibility controls, private transactions and hosted maintenance architecture retain their existing ownership.

## Evidence and scope

| Check | Baseline result | Evidence |
| --- | --- | --- |
| Eligible catalogue | 8,344 rows in 28 bounded read-only D1 pages. The same 8,344 game slugs appear in the production sitemap. | `catalogue/page-*.json`, `surfaces-before/sitemap-catalogue.xml` |
| Record-level checks | 8,326 pass. Seventeen records combine a false free flag with a Free monetization label. One legacy date fails exact date validation. Two aliases point to admitted slugs. Shared identifiers produced 112 groups for review, including legitimate edition pairs. | `audit-before/summary.json` and `audit-before/catalogue.ndjson` |
| Public placements | 678 captured placements. Four pass this matrix's evidence requirements, nine have confirmed issues and 665 need additional evidence for a full quality verdict. | `audit-before/placements.ndjson` |
| API observations | 55 of 57 initial requests succeeded. RPG Explore returned 503 in 3,496 ms. The October 2026 Calendar request returned 503 in 4,276 ms, then returned 200 on a later bounded read. | `surfaces-before/capture.json` |
| Route inventory | 110 application route entries from the source tree. The catalogue sitemap is the independent concrete URL inventory. | `audit-before/routes.json` |
| Offline filter matrix | 2,656 combinations agreed between an independent JavaScript predicate and SQLite predicate over the captured catalogue. | `audit-before/offline-filter-parity.ndjson` |
| Public browser sampling | 24 route and viewport scenarios captured on fresh anonymous browser contexts. Vercel and Cloudflare routing can differ for private sessions. | `pages-before/observations.json` and companion images |
| Managed collections | 20 published system collections with 162 observed memberships. The detail payloads carry the served counts and game IDs for comparison. | `surfaces-before/curated-*.json` |

The supporting directory is `output/playwright/product-quality-35cb38d/` in the validation workspace. It contains public evidence only. Raw snapshots, screenshots and bulky generated matrices stay outside the release commit. The scripts under `scripts/capture-product-*.mjs` and `scripts/audit-product-placements.mjs` reproduce the collection and matrix. A placement can remain unverified when a validated slug and release date exist but exact edition, visual suitability or current provider evidence is missing. The offline filter test covers filtering, while live serving, order, pagination and interaction require their own checks. The earlier `8,344`-document reliability run provides the unchanged game rendering baseline.

## Hero

All six baseline slides were captured and inspected at 1,440, 768 and 390 pixels in both themes. The revised renderer was exercised with 36 local browser captures. The asset table distinguishes native pixels from the baseline desktop browser delivery measured in that replay. Worker and browser selection can change the delivered variant.

| Baseline slide | Role | Native baseline | Delivered desktop | Reviewed treatment |
| --- | --- | ---: | ---: | --- |
| Enshrouded | Gameplay screenshot | 3,840 × 2,160 | 480 × 270 | Exact Steam app 1203620 promotional hero at 1,920 × 620. Present-tense game description. |
| Valheim | IGDB promotional artwork | 3,184 × 1,793 | 1,438 × 810 | Retain art. Separate the 2021 Early Access milestone and 2026 full release. |
| Counter-Strike 2 | Gameplay screenshot | 1,920 × 1,080 | 960 × 540 | Exact Steam app 730 promotional hero at 1,920 × 620. Keep CS2 activity canonical. |
| Grounded | IGDB promotional artwork | 3,840 × 2,160 | 1,440 × 810 | Retain art. Exact game and Steam mapping identify a paid base game. |
| Balatro | Gameplay screenshot | 1,920 × 1,080 | 960 × 540 | Exact Steam app 2379780 promotional hero at 1,920 × 620. |
| Ace Combat 8 | Gameplay screenshot | 1,920 × 1,080 | 1,440 × 810 | Remove routine hero eligibility for its screenshot. The worldwide launch was October 2, 2026. Deluxe advance access was a preorder benefit. |

Steam supplied no admitted library hero for Ace Combat 8 in the bounded check. Schedule I was absent from the observed live rotation. Its old gameplay screenshot override was also removed. Candidate selection admits official promotional sources and high-resolution IGDB artwork rather than selecting titles to fill fixed category slots. The new layout reserves readable copy space, uses a dedicated landscape crop on small screens and provides pause, direct slide selection, arrow keys, swipe and reduced-motion handling. A low-confidence fallback suppresses synthesized verdict prose. Exact Steam artwork served at 1,920 × 620 is reported at its true aspect ratio. [Steam Grounded](https://store.steampowered.com/app/962130/Grounded/) · [Bandai Namco global launch](https://en.bandainamcoent.eu/ace-combat/news/ace-combat-8-wings-of-theve-takes-flight-today) · [Bandai Namco advance access](https://en.bandainamcoent.eu/ace-combat/news/ace-combat-8-wings-of-theve-launches-early-access)

## Corrections and acceptance boundaries

| Area | Finding and correction | Evidence or boundary |
| --- | --- | --- |
| Activity | Homepage's occupied hero identities excluded CS2 from the homepage activity rail although Browse included it. Browse and homepage now classify against the same bounded, visibility-filtered player cohort, and `/trending` redirects to Popular Now. Fresh growth, fresh current counts, older qualifying growth, established popularity and editorial choices retain distinct labels. | The matrix keeps timestamps and growth evidence. Missing Steam coverage is not treated as zero activity or evidence of decline. |
| Homepage ranking | Top Rated's generic card badge could hide the selection reason under On Sale. Its badge and description now describe the actual confidence and evidence-weighted selection. New Releases remains bounded by the existing 90-day release selection. | Current deal pricing, regional destinations and complete review provenance require per-provider evidence. |
| Anticipation | The provider carried an old placeholder or TBA for No Rest for the Wicked. Its matched source receives March 2027 at month precision without overwriting an original Early Access launch. | [Moon Studios release announcement](https://norestforthewicked.com/news/no-rest-for-the-wicked-1-0-delay-announcement). Path of Exile 2 and Titan Quest II already displayed the announced full-release dates in the before capture. |
| Explore and Calendar | Explore distinguishes playable Early Access from unreleased titles and labels RAWG library interest. When the default genre query hits the PostgreSQL statement timeout observed in Vercel logs (`57014`), a separately certified Browse projection can provide explicitly labelled relevance results. Calendar and Explore prefer art sized for their landscape roles. | SQL ranking remains the first choice. Combined Calendar provider samples can degrade independently. |
| Free to Play | The feed accepted promotional entries and affiliate redirects. The changed endpoint verifies the catalogue identity and permanent free flag, screens out demos, temporary trials and other promotions, and emits exact store links. | The fallback is an independently certified Browse cohort. Feed and fallback capacity varies with fresh admitted records. |
| Gaming news | The gaming feed admitted adjacent entertainment headlines, daily puzzle hints and unrelated merchandise. The shared relevance predicate now screens the observed classes of leakage. | Publisher effort, headline context and missing provider publish dates are preserved as evidence limits. |
| Curated lists | The served Sci-Fi Epics and Best Strategy lists each had four games. Best Strategy & Builder had two. Verified category mismatches were Dispatch in Horror, DREDGE in Action RPG, Half-Life 2 in Multiplayer, PAC-MAN Championship Edition DX+ in Roguelites and I Am Your Beast in Open World. Managed eligibility now excludes those exact mismatches. | Hosted previews and existing guarded publication are required for actual stored memberships. Editorial overrides and existing user lists remain protected. [Dispatch](https://store.steampowered.com/app/2592160/Dispatch/) · [DREDGE](https://store.steampowered.com/app/1562430/DREDGE/) · [Half-Life 2](https://store.steampowered.com/app/220/HalfLife_2/) · [PAC-MAN](https://store.steampowered.com/app/236450/PACMAN_Championship_Edition_DX/) · [I Am Your Beast](https://store.steampowered.com/app/1876590/I_Am_Your_Beast/) |
| Developer routing | The Valheim developer label uses Iron Gate Studio. Its certified existing developer URL is `/developers/dvoid`, which returned 200. The guessed `/developers/iron-gate-studio` returned 404. | The existing link in game details uses the certified legacy URL. |
| Shared artwork | Quality checks retain the existing portrait, landscape and gallery roles and the approved signed incremental artwork path. Legacy catalogue cards with unverified or missing images still require matched source evidence. | The visual review samples are evidence of the specific rendered cards, not an exhaustive image decode or manual edition check for 8,344 games. |
| Private and privileged flows | Prior signed-in, isolated fixture and ownership evidence remains part of the product baseline. This release changes public discovery and presentation. | Anonymous browser results do not verify private state changes. Privileged acceptance requires an existing authorized administrator. |

Current browsing references were reviewed alongside the [historical product refinement](../2026-11-15/PRODUCT_REFINEMENT.md). Steam's distinct store and community concepts, RAWG's interest metrics, OpenCritic's source attribution and SteamGridDB's separate asset types support separate labels and media roles here. They do not supply authority to relabel the local catalogue or reproduce competitor designs.

The validation captures use bounded requests and no full Supabase export. A sampled timing measures one response in its observed cache state. Sustained capacity and monthly charges cannot be inferred from those timings. Exact provider rights, deployment checks and post-release readbacks belong to the release entry below.

## Release verification

Candidate baseline captures and isolated tests are distinct from the hosted CI result, production browser captures and signed publication receipts. Record the exact deployed commit, production aliases and hosted changes here when accepted.
