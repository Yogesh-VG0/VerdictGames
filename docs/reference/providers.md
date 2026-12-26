# Data providers and ingestion

[Technical reference](../../DOCUMENTATION.md) · [API contracts](api.md) · [Scoring](scoring.md)

## Provider responsibilities

| Provider | Access and evidence | Cache, budget and failure behavior |
| --- | --- | --- |
| [RAWG](../../src/lib/external/rawg.ts) | Server API key. Search/details, launch facts, supported platforms, genres/tags, background art, ratings and Metacritic evidence. | Request deadlines and bounded retries are route/job-specific. The native [RAWG client](../../scripts/lib/rawg-client.mjs) implements concurrency, retry, timeout and circuit guards through configured defaults. Scheduler budgets and snapshots allow bounded deferral during outages. |
| [IGDB](../../src/lib/external/igdb.ts) | Twitch client-credentials OAuth with client ID and bearer token. Uses game/studio/release/media identifiers, critic aggregate, playtime where available, modes and canonical matching. | Token reuse and bounded calls. The independent [fallback](../../scripts/lib/igdb-fallback.mjs) can discover metadata during RAWG failure. The weekly [evidence collector](../../ops/igdb-evidence) validates exact identity and preserves unavailable playtime as missing. |
| [Steam](../../src/lib/external/steam.ts) | Public store and user review endpoints, plus Web API credentials where required. Official app identity, availability, price, news, requirements, achievements and activity. | Cache excerpts on a bounded schedule. Requirements and reviews share public mapping reads. Player refresh has finite cohorts, replay-safe scheduling and separate data freshness. Public render paths avoid starting broad enrichment. |
| [CheapShark](../../src/lib/external/cheapshark.ts) | Public lookup of title/store deal evidence. | A price is shown only with suitable source evidence. Provider absence can leave an offer list empty. Transient errors follow the consumer's deadline and fallback policy. |
| [Wikipedia](../../src/lib/external/wikipedia.ts) | Public REST summary and provenance for matched game identity. | Optional during enrichment. Prefer a validated excerpt, then other matching sources. Failure leaves the core catalogue record usable. |
| [HowLongToBeat](../../src/lib/external/howlongtobeat.ts) | Optional third-party playtime evidence with validation of identity and values before use. | Uses bounded lookups where invoked. Keep missing values absent and selection stable when a partial refresh cannot validate a replacement. |
| [GX Corner](../../src/lib/external/gxcorner.ts) | The existing US English integration reads news headlines, calendar, top games, most liked, highlights, free offers and deals. Provider reuse permission and rate limits require separate confirmation. | [Durable GX cache](../../src/lib/external/gx-cache.ts) isolates feed keys. Calendar can use month snapshots. [News](../../src/lib/external/gx-news-cache.ts) has separate Data Cache keys, one-hour revalidation, a two-hour maximum accepted success age and a best-effort durable outage refresh. |
| [Google Play](../../src/lib/external/googleplay.ts) and [App Store](../../src/lib/external/appstore.ts) | Android and iOS listing metadata checked against title, publisher, platform, store ID and listing qualification. | Mobile jobs use small gated batches. Weak or ambiguous listings can remain unverified. Mobile data is its own evidence layer rather than the source for the primary game record. |
| [Cloudinary media helpers](../../src/lib/utils/image-optimize.ts) | Optional admin upload and transformation. Stored source URLs and crop intent feed safe images and responsive artwork. | Uploads check type and size, and transformation returns a supported URL. Provider failures can use existing artwork or placeholder layouts. |

## GX refresh behavior

The [GX transport](../../src/lib/external/gx-transport.ts) coalesces concurrent requests for the same feed, limits each response to 4 MiB and respects the shorter of its five-second timeout and the caller's deadline. It uses returned HTTP validators for feeds outside the framework fetch cache when the provider permits caching. Failures defer the next attempt by 30 seconds, doubling up to 30 minutes. A longer Retry-After takes precedence. A 429 also pauses requests to that origin for at least a minute. Validators and deferrals apply to one warm process. These safeguards cannot enforce a provider quota across deployments.

News takes up to 100 entries each from the popular list and the main feed. A page shows up to 13 stories from those shared snapshots. Source selection and pagination make no extra provider requests. The displayed timestamp records the oldest known check across the available feeds. The integration has no verified article publication timestamps.

## Identity and freshness

1. Resolve a canonical title/edition using title normalization, known slugs, strong provider identity and corroborating platform/studio data. Reserve UUID as the database identity. Record raw provider identifiers in `game_sources` and store supported per-provider evidence on the game row.
2. Retrieve bounded enrichment from the matched providers. Consult release precision, verified full-release evidence and official artwork. Reject trailers, wrong editions and unmatched storefront references from authoritative fields. Preserve good existing data when a new observation is incomplete.
3. Calculate score, confidence and release state. Provider counts are evidence, and may refer to different source samples. A missing value stays missing in provider-facing UI. [Formula and mapping rules](scoring.md)
4. Write the reviewed game and source association. The direct CLI and app route pipelines share the same core identity invariants, and each has its own integration points. Validate changes before publication or priority selection. Expensive operations remain outside request-time public lookups.
5. Use refresh job ledgers, leases and provider budgets to bound recurring work. Separate observation freshness from editorial update timestamps. Select only meaningful writes for small update batches. Guards on visibility, aliases, mutation receipts and capture have additional staged requirements.

## Main paths

- [Application ingest](../../src/lib/services/ingest.ts) starts at a candidate, handles exact tracked matches and composes external evidence before its controlled write. Initial and refreshed fields may differ.
- [Direct CLI ingest](../../scripts/lib/ingest-pipeline.mjs) is shared by scheduled discovery and bounded imports. It connects through the scoped DB adapter, records provenance and updates durable progress under the relevant lock.
- [Upcoming snapshots](../../src/lib/services/upcoming-snapshot.ts) and [calendar](../../src/lib/services/calendar.ts) keep time ranges and freshness explicit. Missing months and partial snapshots have different UI states.
- [Editorial list governance](../../src/lib/admin/seedEditorialLists.ts) and the [curated publisher](../../scripts/lib/curated-publisher.mjs) reconcile canonical UUID placements. Automated results preserve user-owned collections.
- [Public screenshot and cover policies](../../src/lib/utils/artwork-policy.mjs) distinguish valid poster, landscape, hero and screenshot evidence. A renderer may fall back to trusted images without overwriting original provenance.
