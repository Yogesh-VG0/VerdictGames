# API reference

[Technical reference](../../DOCUMENTATION.md) · [Client and data types](application.md) · [Configuration](configuration.md)

The catalogue covers all 72 explicit JSON API route files and the app sitemap route. Methods below are exported handlers. Framework-provided HEAD/OPTIONS behavior is implicit. All paths are same-origin relative to the application host.

## Response conventions

Most methods use `{ success: true, data }` or `{ success: false, error, code? }`. Legacy admin batch routes can return direct JSON objects and the OAuth callback returns redirects. The type of data depends on the method: single public model, array, paginated result, counts or operation receipt. Successful results may include bounded partial/fallback data. Identity-dependent success and standard errors explicitly suppress shared caching where the common response helpers are used. A retryable dependency failure is distinct from a confirmed missing record. HTTP 503 helpers can set Retry-After. No transport status implies that a deferred or partially successful batch wrote every row.

The [request proxy](../../src/proxy.ts) applies origin validation to browser mutations and rate limits API route families. Default fixed-window limits are 60 reads, 20 writes, 10 Auth requests and five cron/ingest requests per 60 seconds. Selected mutations use an atomic shared counter. Infrastructure protection may respond earlier. Global 403/429 responses are in addition to method-specific status codes. Mutations still require their listed authorization.

## Admin

### `GET /api/admin/audit`

Read recent audit activity.

- **Input.** None.
- **Output.** Audit entries with entity, action, timestamp and change fields.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/audit/route.ts#L5)

### `POST /api/admin/backfill-header-images`

Analyze or update catalogue header artwork in bounded batches.

- **Input.** Query dryRun and limit.
- **Output.** Message, processed, optimized, skipped and per-item details where available.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/backfill-header-images/route.ts#L22)

### `GET /api/admin/backfill-header-images`

Preview eligible header image work.

- **Input.** Optional limit.
- **Output.** Image analysis and counts.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/backfill-header-images/route.ts#L154)

### `POST /api/admin/backfill-prices`

Refresh a bounded Steam price batch.

- **Input.** Optional chunk.
- **Output.** Updates, skips, remaining count and errors. This handler returns a direct JSON object.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/backfill-prices/route.ts#L18)

### `POST /api/admin/backfill-scores`

Calculate v2 scores for a bounded batch or inspect progress when none remain.

- **Input.** Optional force query flag.
- **Output.** Direct JSON counts for updated, remaining, skipped or total scored.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/backfill-scores/route.ts#L34)

### `GET /api/admin/editorial-reviews/[id]`

Load a single authored editorial row, including drafts.

- **Input.** Editorial UUID in path.
- **Output.** Editorial row.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `404`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/editorial-reviews/[id]/route.ts#L7)

### `PATCH /api/admin/editorial-reviews/[id]`

Edit the authored review and publication fields.

- **Input.** Editable editorial fields in JSON. Publishing can stamp published_at.
- **Output.** Updated editorial row.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/editorial-reviews/[id]/route.ts#L38)

### `DELETE /api/admin/editorial-reviews/[id]`

Delete the selected editorial entry.

- **Input.** Editorial UUID in path.
- **Output.** Object containing deleted.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/editorial-reviews/[id]/route.ts#L92)

### `GET /api/admin/editorial-reviews`

Page editor-owned operations over reviews and drafts.

- **Input.** Optional gameId and page.
- **Output.** reviews, total, page and pageSize.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/editorial-reviews/route.ts#L6)

### `POST /api/admin/editorial-reviews`

Create an editorial draft or published review.

- **Input.** JSON game_id and content required. Supports title, score, verdict_label, pros, cons, playtime_hours, platform_played, version_reviewed, is_published, is_featured.
- **Output.** Created editorial row.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/editorial-reviews/route.ts#L48)

### `POST /api/admin/featured`

Set or clear editorial and trending overrides.

- **Input.** JSON gameId, featured, trending and optional manualScore. Supply featured or trending as expected by the handler.
- **Output.** Object containing updated.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/featured/route.ts#L7)

### `DELETE /api/admin/games/[id]/delete`

Delete a canonical game and cascade dependencies atomically on the incumbent.

- **Input.** Game UUID. When the staged guard is enabled, include a stable Idempotency-Key and X-Verdict-Expected-Slug.
- **Output.** Deletion receipt. Direct path returns deleted, slug and title. Guarded result records affected rows and rejects cancelled or uncertain operations.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `404`, `409`, `500`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/[id]/delete/route.ts#L15)

### `POST /api/admin/games/[id]/ingest`

Refresh an existing tracked game through a selected provider.

- **Input.** Game UUID in path. JSON source and forceOverwrite control the refresh.
- **Output.** Provider receipt or ingest result. Unknown game returns 404.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `404`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/[id]/ingest/route.ts#L8)

### `GET /api/admin/games/[id]`

Load the administrative edit projection for a game.

- **Input.** Game UUID in path.
- **Output.** Game row including fields needed for the edit revision check.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `404`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/[id]/route.ts#L15)

### `PATCH /api/admin/games/[id]`

Update whitelisted game metadata and audit the change.

- **Input.** Game UUID, editable game fields and optional _reason. Supply the required X-Verdict-Game-Revision from the edit read.
- **Output.** Updated game. Stale or missing revision can return 409. Guarded visibility operations can return retryable 503.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `404`, `409`, `500`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/[id]/route.ts#L35)

### `GET /api/admin/games`

Search and page admin catalogue rows.

- **Input.** q, page, filter, section and sort.
- **Output.** games, total, page and pageSize.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/route.ts#L37)

### `POST /api/admin/games`

Ingest a provider candidate, add a manual game or create a verified store-linked entry.

- **Input.** JSON mode, title and mode-specific source/identity or game metadata. Invalid identity or duplicate slug is refused.
- **Output.** Game ID, slug, message and applicable mode fields.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `409`, `422`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/route.ts#L219)

### `GET /api/admin/games/search-preview`

Return provider candidates before a write.

- **Input.** Required q and optional source.
- **Output.** Candidate rows and provider counts.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/games/search-preview/route.ts#L18)

### `POST /api/admin/optimize-image`

Generate a Cloudinary transformation URL without uploading.

- **Input.** JSON url and optional preset, default hero.
- **Output.** Original and optimized URL, optimization flag and metadata.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/optimize-image/route.ts#L22)

### `GET /api/admin/optimize-image`

Preview the selected image transformation.

- **Input.** Required url and optional preset query values.
- **Output.** Image optimization information.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/optimize-image/route.ts#L68)

### `GET /api/admin/provider-usage`

Read provider usage and budget summaries.

- **Input.** None.
- **Output.** Bounded time/count summary.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/provider-usage/route.ts#L11)

### `GET /api/admin/reviews`

List community reviews for moderation.

- **Input.** page.
- **Output.** reviews, total, page and pageSize.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/reviews/route.ts#L7)

### `POST /api/admin/reviews`

Create an administrator-authored community review.

- **Input.** JSON gameId, rating, title, bodyText, optional pros, cons and platform.
- **Output.** 201 with review id.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `201`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/reviews/route.ts#L30)

### `DELETE /api/admin/reviews`

Remove one community review for moderation.

- **Input.** JSON reviewId.
- **Output.** Object containing deleted.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/reviews/route.ts#L71)

### `GET /api/admin/scheduler-runs`

Read job history and scheduler summary.

- **Input.** Optional limit and job.
- **Output.** runs and summary. Dependency loss can return 503.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/scheduler-runs/route.ts#L7)

### `POST /api/admin/scheduler-runs/trigger`

Submit an allowed manual scheduler action or return its GitHub-only instruction.

- **Input.** JSON job and optional params.
- **Output.** Job, message, outcome and possible upstream status/data. The body can represent a failed operation on HTTP 200.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract. Route settings are `maxDuration = 300`.
- [Handler source](../../src/app/api/admin/scheduler-runs/trigger/route.ts#L72)

### `GET /api/admin/scheduler-runs/trigger`

Read the supported trigger catalogue.

- **Input.** None.
- **Output.** jobs.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract. Route settings are `maxDuration = 300`.
- [Handler source](../../src/app/api/admin/scheduler-runs/trigger/route.ts#L153)

### `POST /api/admin/seed-lists`

Rebuild system-managed editorial placements through the admin seeder.

- **Input.** None.
- **Output.** Per-list results. User-owned collections are outside the seed scope.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/seed-lists/route.ts#L5)

### `GET /api/admin/seed-lists`

Preview the configured seed definitions.

- **Input.** None.
- **Output.** Message and list summaries.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/seed-lists/route.ts#L13)

### `GET /api/admin/stats`

Read dashboard totals.

- **Input.** None.
- **Output.** totalGames, totalReviews and totalUsers.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/stats/route.ts#L5)

### `POST /api/admin/upload`

Validate and upload an administrator-selected media asset.

- **Input.** Multipart file with optional folder, gameSlug and assetType.
- **Output.** Cloudinary upload and optimized media information.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `400`, `401`, `403`, `500`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/upload/route.ts#L36)

### `GET /api/admin/users`

Search and page admin profile data.

- **Input.** q and page.
- **Output.** users, total, page and pageSize.
- **Access and status.** Verified profile with administrator role. Handler responses observed in the implementation: `200`, `401`, `403`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/admin/users/route.ts#L6)

## Authentication

### `POST /api/auth/bootstrap`

Create or confirm the signed-in Auth identity's profile.

- **Input.** Verified session without JSON fields.
- **Output.** Object containing created.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `401`, `500`, `503`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/auth/bootstrap/route.ts#L14)

### `GET /api/auth/callback`

Exchange a PKCE/OAuth code or land on the explicit email confirmation page.

- **Input.** Optional code, flow and safe application-relative next.
- **Output.** 307 redirect to the approved application origin. Recovery and OAuth errors redirect through their own paths.
- **Access and status.** Public read. Handler responses observed in the implementation: `307`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/auth/callback/route.ts#L31)

### `GET /api/auth/check-username`

Preflight a proposed handle against validation and availability rules.

- **Input.** Required username.
- **Output.** available and optional reason. Missing input returns 400. Unavailable verification returns 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/auth/check-username/route.ts#L13)

### `GET /api/auth/me`

Load the verified session's app profile.

- **Input.** Session cookies without parameters.
- **Output.** Own identity and profile snapshot. 401 anonymous, 404 missing profile, 503 temporary verification failure.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `401`, `404`, `503`.
- **Caching.** Private no-store for identity-dependent data. Route settings are `maxDuration = 10`.
- [Handler source](../../src/app/api/auth/me/route.ts#L12)

## Discovery and indexing

### `GET /api/calendar`

Load releases for a calendar month.

- **Input.** Optional month in YYYY-MM format and limit. The month defaults to current and invalid syntax returns 400.
- **Output.** Calendar month data and source/partial status. A degraded partial payload may still return 200.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Eligible successes use s-maxage=300 and stale-while-revalidate=3600. Unavailable partial results use no-store. Route settings are `revalidate = 300`.
- [Handler source](../../src/app/api/calendar/route.ts#L18)

### `GET /api/compare`

Load two public games for comparison.

- **Input.** g1 and g2 game slugs.
- **Output.** game1 and game2. Missing game 404, dependency failure 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `404`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `revalidate = 300`.
- [Handler source](../../src/app/api/compare/route.ts#L18)

### `GET /api/developers/[slug]`

Return a developer or publisher hub from the public projection.

- **Input.** Studio slug in path.
- **Output.** Developer hub, authored/published games and aggregates. 404 when absent and 503 on dependency failure.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`, `503`.
- **Caching.** Success uses s-maxage=3600 and stale-while-revalidate=3600. Route settings are `revalidate = 3600`, `maxDuration = 30`.
- [Handler source](../../src/app/api/developers/[slug]/route.ts#L15)

### `GET /api/editorial-reviews`

Page public editorial reviews.

- **Input.** Optional page.
- **Output.** reviews, total, page and pageSize.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/editorial-reviews/route.ts#L5)

### `GET /api/homepage`

Return the homepage rails and aggregate dependency state.

- **Input.** None.
- **Output.** Homepage data, degradation status and scoped Server-Timing. Complete dependency loss returns 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Successful slices and dependency results have separate cache policies. Empty degraded aggregate is no-store. Route settings are `dynamic = "force-dynamic"`, `maxDuration = 30`.
- [Handler source](../../src/app/api/homepage/route.ts#L25)

### `GET /api/rawg/lists`

Read a ranked Explore category from the app catalogue with the supported fallback.

- **Input.** type, page, pageSize up to 40, year, genre, sort and platform. Invalid filter/category combinations return 400.
- **Output.** Explore result with cards, count or paging, rank and optional degradation marker.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Success uses s-maxage=3600 with a one-day stale window. Degraded success uses 60s/300s.
- [Handler source](../../src/app/api/rawg/lists/route.ts#L7)

### `GET /api/recommendations`

Load optional personalized or public fallback recommendations.

- **Input.** limit, context and bounded exclude. Homepage context requests a personalized indicator.
- **Output.** Game cards, or games and personalized for homepage. Account changes can return 401.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `401`, `503`.
- **Caching.** Private no-store even when public fallback is used. Route settings are `dynamic = "force-dynamic"`, `maxDuration = 15`.
- [Handler source](../../src/app/api/recommendations/route.ts#L27)

### `GET /api/search`

Search or Browse the ranked catalogue with normalized facets.

- **Input.** q, platform, genre, year, monetization, sort and page, plus the shared tab parser. Defaults and invalid values are normalized.
- **Output.** Search result with cards, pagination and possible notice. Analysis and card hydration share normalized ranking keys.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Eligible results use s-maxage=300 and stale-while-revalidate=300. Trending and degraded upcoming results use no-store. Route settings are `revalidate = 300`, `maxDuration = 15`.
- [Handler source](../../src/app/api/search/route.ts#L16)

### `GET /sitemap.xml`

Serve the live XML sitemap with a separate gated durable-reader path.

- **Input.** None.
- **Output.** UTF-8 XML or a retryable plaintext 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Incumbent success uses six-hour shared freshness with a 24-hour stale window. The gated certified reader uses no-store. Route settings are `maxDuration = 60`.
- [Handler source](../../src/app/sitemap.xml/route.ts#L7)

## Scheduler, ingestion and preview

### `GET /api/cron/discover`

Run the legacy server discovery entry point.

- **Input.** deep=true and page are optional.
- **Output.** Discovered, newly ingested, existing and error counts, timestamp and mode.
- **Access and status.** Authorized server bearer credential. Handler responses observed in the implementation: `200`, `401`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract. Route settings are `maxDuration = 300`.
- [Handler source](../../src/app/api/cron/discover/route.ts#L62)

### `GET /api/cron/re-enrich`

Process a bounded stale-game metadata batch.

- **Input.** Optional limit, default 10.
- **Output.** Refresh results, counts and outcomes.
- **Access and status.** Authorized server bearer credential. Handler responses observed in the implementation: `200`, `401`, `500`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract. Route settings are `maxDuration = 300`.
- [Handler source](../../src/app/api/cron/re-enrich/route.ts#L23)

### `GET /api/cron/refresh-trending`

Refresh the supported trending/featured job path.

- **Input.** No query args.
- **Output.** Counts and timing or a skipped/lastRun receipt when locked.
- **Access and status.** Authorized server bearer credential. Handler responses observed in the implementation: `200`, `401`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/cron/refresh-trending/route.ts#L75)

### `POST /api/ingest/batch`

Ingest an authorized series of RAWG queries.

- **Input.** JSON queries array with up to 50 entries. Entries are trimmed and invalid or too-short strings are discarded.
- **Output.** total, succeeded, failed, alreadyExisted and results.
- **Access and status.** Authorized server bearer credential. Handler responses observed in the implementation: `200`, `400`, `401`, `500`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/ingest/batch/route.ts#L15)

### `POST /api/ingest/game`

Ingest one game through the RAWG-oriented application pipeline.

- **Input.** JSON query trimmed to 2–200 characters and optional forceRefresh, default false.
- **Output.** Ingest result, with 200 for success or 422 for a handled unsuccessful result.
- **Access and status.** Authorized server bearer credential. Handler responses observed in the implementation: `200`, `400`, `401`, `422`, `500`, `503`.
- **Caching.** Operational session or mutation responses have no shared catalogue cache contract.
- [Handler source](../../src/app/api/ingest/game/route.ts#L15)

### `GET /api/internal/catalogue-preview`

Exercise the separately gated protected catalogue boundary.

- **Input.** Verified preview credentials and allowed candidate route through the delegated preview configuration.
- **Output.** Prepared preview response or explicit denial/unavailable result. The route is not a public catalogue client API.
- **Access and status.** Protected preview policy. Handler responses observed in the implementation include `200`, `400`, `404`, and `503`. Delegated preview status and Retry-After may be propagated.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/internal/catalogue-preview/route.ts#L5)

## Community and collections

### `POST /api/follow`

Follow or unfollow a profile.

- **Input.** JSON targetProfileId and action follow/unfollow. Self-follow is rejected.
- **Output.** Object containing following.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/follow/route.ts#L10)

### `GET /api/library`

Load the current profile's collection.

- **Input.** Optional status. Use all to remove the filter.
- **Output.** Array of UserGame items and compact game cards.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `401`, `503`.
- **Caching.** Private no-store for identity-dependent data. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/library/route.ts#L17)

### `POST /api/library`

Insert a library row or update only supplied fields.

- **Input.** JSON gameId and at least one of status, notes, personalRating, hoursPlayed, startedAt, completedAt. Notes ≤5,000, rating 0–100 or null, hours 0–1,000,000, dates YYYY-MM-DD or null.
- **Output.** Updated UserGame. Concurrency handling preserves omitted data and reuses the winning row after a duplicate first insert.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/library/route.ts#L52)

### `DELETE /api/library`

Remove a game from the caller's library.

- **Input.** JSON gameId.
- **Output.** Object containing removed.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/library/route.ts#L88)

### `GET /api/library/stats`

Return statistics for the caller's library only.

- **Input.** Session cookies.
- **Output.** Status, platform and play-time aggregates permitted by the private projection.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `401`, `503`.
- **Caching.** Private no-store for identity-dependent data. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/library/stats/route.ts#L10)

### `GET /api/lists/[slug]`

Read a public list or authorized owned collection.

- **Input.** List slug and scope. Owned scope requires a session.
- **Output.** GameList with placements. 404 absent, 401 for anonymous owned scope, 503 unavailable.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `400`, `401`, `404`, `503`.
- **Caching.** Public success has 300s shared freshness and 300s stale revalidation. Owned scope is no-store. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/lists/[slug]/route.ts#L6)

### `GET /api/lists`

Read public/system lists or the caller's authorized list cohort.

- **Input.** page, scope, owner, kind and view. Invalid combinations return 400.
- **Output.** Items or the paginated summary projection.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `400`, `401`, `503`.
- **Caching.** Public success has 300s shared freshness and 300s stale revalidation. Owned scope is no-store. Route settings are `dynamic = 'force-dynamic'`.
- [Handler source](../../src/app/api/lists/route.ts#L7)

### `GET /api/profile/[username]/reviews`

Read a profile's published reviews and optional viewer vote state.

- **Input.** Public username in path.
- **Output.** Review array, possibly empty. Dependency loss returns 503.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Viewer-state response is private.
- [Handler source](../../src/app/api/profile/[username]/reviews/route.ts#L9)

### `GET /api/profile/[username]`

Read a public profile and its allowed public aggregates.

- **Input.** Username in path.
- **Output.** Public User projection without private identity fields or 404.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `maxDuration = 30`.
- [Handler source](../../src/app/api/profile/[username]/route.ts#L16)

### `PATCH /api/profile/settings`

Update the verified caller's profile metadata.

- **Input.** JSON display_name, bio, avatar_url and favorite_genres. Names ≤100, bio ≤1,000, ≤20 genres.
- **Output.** Message and allowed updated profile fields.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/profile/settings/route.ts#L10)

### `POST /api/profile/settings`

Upload the caller's own profile avatar.

- **Input.** JSON avatar base64 and contentType. Only JPEG/PNG/WebP up to 2 MB.
- **Output.** avatarUrl.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/profile/settings/route.ts#L73)

### `GET /api/reviews/[id]/comments`

Read the bounded comment tree for a review.

- **Input.** Review UUID and optional limit.
- **Output.** Thread roots with replies.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/reviews/[id]/comments/route.ts#L15)

### `POST /api/reviews/[id]/comments`

Write a root comment or validated reply.

- **Input.** JSON body with up to 2,000 characters and optional parentId from the same thread.
- **Output.** Created ReviewComment.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/reviews/[id]/comments/route.ts#L68)

### `POST /api/reviews/[id]/vote`

Set, switch or toggle a vote.

- **Input.** Review UUID and JSON value 1 or -1.
- **Output.** voted, userVote, helpful and notHelpful.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `404`, `500`.
- **Caching.** Private no-store for identity-dependent data.
- [Handler source](../../src/app/api/reviews/[id]/vote/route.ts#L16)

### `GET /api/reviews`

Page public reviews while including optional current-user vote state.

- **Input.** sort, platform and page.
- **Output.** Paginated review data with viewer-sensitive response policy.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`.
- **Caching.** Viewer-state payloads and writes are private. Route settings are `dynamic = "force-dynamic"`, `maxDuration = 30`.
- [Handler source](../../src/app/api/reviews/route.ts#L18)

### `POST /api/reviews`

Submit a community review for a game.

- **Input.** JSON gameId, integer rating 0–100, title 3–200 characters, bodyText up to 10,000 characters, up to 10 pros and 10 cons, and optional platform (defaults to PC).
- **Output.** 200 with the created review identifier. Duplicate submissions return 400.
- **Access and status.** Verified caller session. Handler responses observed in the implementation: `200`, `400`, `401`, `500`.
- **Caching.** Viewer-state payloads and writes are private. Route settings are `dynamic = "force-dynamic"`, `maxDuration = 30`.
- [Handler source](../../src/app/api/reviews/route.ts#L98)

## Game catalogue

### `GET /api/games/[slug]/achievements`

Read Steam achievements for the tracked game.

- **Input.** Slug and optional limit.
- **Output.** Achievements and total with Steam context or a supported empty result.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`, `500`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/games/[slug]/achievements/route.ts#L13)

### `GET /api/games/[slug]/deals`

Read available storefront deal evidence and tracked pricing.

- **Input.** Game slug.
- **Output.** deals plus available current/lowest price, currency and free status.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`, `500`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/games/[slug]/deals/route.ts#L13)

### `GET /api/games/[slug]/editorial`

Read published editorial reviews associated with the game.

- **Input.** Game slug.
- **Output.** Object containing reviews.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `maxDuration = 10`.
- [Handler source](../../src/app/api/games/[slug]/editorial/route.ts#L39)

### `GET /api/games/[slug]/news`

Read Steam news for the verified game mapping.

- **Input.** Slug and optional bounded count.
- **Output.** title, news and Steam App ID where available. No verified mapping can yield an empty result.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `404`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/games/[slug]/news/route.ts#L13)

### `GET /api/games/[slug]/related`

Rank bounded related-game candidates from the catalogue.

- **Input.** Slug and optional bounded limit.
- **Output.** Array of public cards with canonical target slug header.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`, `503`.
- **Caching.** Eligible success uses s-maxage=300 and stale-while-revalidate=300. Route settings are `revalidate = 300`, `maxDuration = 15`.
- [Handler source](../../src/app/api/games/[slug]/related/route.ts#L19)

### `GET /api/games/[slug]/reviews`

Page game community reviews and optional viewer vote state.

- **Input.** sort, page capped at 100, and public=1 to omit viewer votes.
- **Output.** Paginated game review result. 404 unknown game and 503 on response-budget failure.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `404`, `503`.
- **Caching.** Viewer-state payloads are private. public=1 skips viewer votes. Route settings are `maxDuration = 15`.
- [Handler source](../../src/app/api/games/[slug]/reviews/route.ts#L24)

### `GET /api/games/[slug]`

Load the canonical public game model.

- **Input.** Game slug and optional rawgId hint.
- **Output.** Game. Headers distinguish requested slug, resolved canonical slug and resolution path. Missing game is 404 and dependency failure 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `404`, `503`.
- **Caching.** Eligible success uses s-maxage=3600 and stale-while-revalidate=300, with canonical resolution headers. Route settings are `revalidate = 3600`, `maxDuration = 30`.
- [Handler source](../../src/app/api/games/[slug]/route.ts#L23)

### `GET /api/games/[slug]/steam-reviews`

Read cached Steam review excerpts.

- **Input.** Game slug and optional bounded limit, default 3.
- **Output.** Cached review payload or an empty supported result. Cache failure is 503 with Retry-After.
- **Access and status.** Public read or a caller-scoped variant when the route requests owned/viewer state. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Success uses s-maxage=300 and stale-while-revalidate=3600. Route settings are `maxDuration = 15`.
- [Handler source](../../src/app/api/games/[slug]/steam-reviews/route.ts#L22)

### `GET /api/games/[slug]/system-requirements`

Load requirements from the public Steam mapping and app details.

- **Input.** Game slug.
- **Output.** OS-specific requirements or requirements:null with no supported data. Timeouts return 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `maxDuration = 10`.
- [Handler source](../../src/app/api/games/[slug]/system-requirements/route.ts#L18)

### `GET /api/games/new-releases`

Read qualified new-release cards.

- **Input.** Optional limit 1–50.
- **Output.** Game cards.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/games/new-releases/route.ts#L7)

### `GET /api/games/stats`

Read aggregate catalogue/application counts.

- **Input.** None.
- **Output.** totalGames, totalReviews, totalUsers and enrichmentSources.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Success uses s-maxage=900 and stale-while-revalidate=3600. Route settings are `dynamic = "force-dynamic"`.
- [Handler source](../../src/app/api/games/stats/route.ts#L11)

### `GET /api/games/top-rated`

Read qualified top-rated cards.

- **Input.** Optional limit 1–50.
- **Output.** Game cards.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting.
- [Handler source](../../src/app/api/games/top-rated/route.ts#L7)

### `GET /api/games/trending`

Read the current validated Trending cohort.

- **Input.** Optional limit between one and the search page-size cap.
- **Output.** Game cards. Issued with a freshness-bound cache lifetime. Incomplete or expired snapshots get a retryable 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Freshness-bounded shared cache duration or no-store.
- [Handler source](../../src/app/api/games/trending/route.ts#L13)

## GX provider projections

### `GET /api/gx/calendar`

Find and reconcile provider release-calendar entries.

- **Input.** Optional month in YYYY-MM.
- **Output.** Provider/calendar response with month scope and source completeness.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `400`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `revalidate = 3600`.
- [Handler source](../../src/app/api/gx/calendar/route.ts#L9)

### `GET /api/gx/deals`

Read the filtered GX deals projection.

- **Input.** None.
- **Output.** Provider deal items or a temporary error.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`, `revalidate = 300`, `maxDuration = 15`.
- [Handler source](../../src/app/api/gx/deals/route.ts#L19)

### `GET /api/gx/deals/snapshot`

Load the compact homepage deals snapshot.

- **Input.** None.
- **Output.** Homepage deal items or 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`.
- [Handler source](../../src/app/api/gx/deals/snapshot/route.ts#L6)

### `GET /api/gx/free-to-play`

Load verified free or eligible subscription cards.

- **Input.** None.
- **Output.** Free-to-play items or 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`, `revalidate = 300`, `maxDuration = 15`.
- [Handler source](../../src/app/api/gx/free-to-play/route.ts#L19)

### `GET /api/gx/highlights`

Load GX discovery highlights.

- **Input.** None.
- **Output.** Highlights items.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`, `revalidate = 300`.
- [Handler source](../../src/app/api/gx/highlights/route.ts#L18)

### `GET /api/gx/news/feed`

Load the main relevant gaming-news feed.

- **Input.** None.
- **Output.** Filtered article items. The serving-path header reports Data Cache or durable fallback.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Public delivery uses the one-hour Data Cache policy and independent durable copy. Errors are no-store. Route settings are `dynamic = "force-dynamic"`.
- [Handler source](../../src/app/api/gx/news/feed/route.ts#L11)

### `GET /api/gx/news/popular`

Load the independent popular-news cohort.

- **Input.** None.
- **Output.** Filtered article items. Cache key and PostgreSQL outage copy are independent of the main feed.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Public delivery uses the one-hour Data Cache policy and independent durable copy. Errors are no-store. Route settings are `dynamic = "force-dynamic"`.
- [Handler source](../../src/app/api/gx/news/popular/route.ts#L11)

### `GET /api/gx/top-games`

Load the GX top-games feed.

- **Input.** None.
- **Output.** Top game items or 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`, `revalidate = 300`, `maxDuration = 15`.
- [Handler source](../../src/app/api/gx/top-games/route.ts#L19)

### `GET /api/gx/top-liked`

Load GX popular/liked games.

- **Input.** None.
- **Output.** Derived public game items. Exhausted downstream deadlines yield 503.
- **Access and status.** Public read. Handler responses observed in the implementation: `200`, `503`.
- **Caching.** Caching is local to the delegated service unless this handler declares a route setting. Route settings are `dynamic = "force-dynamic"`, `revalidate = 300`.
- [Handler source](../../src/app/api/gx/top-liked/route.ts#L19)
