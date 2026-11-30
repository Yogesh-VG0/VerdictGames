# Application, UI and models

[Technical reference](../../DOCUMENTATION.md) · [API contracts](api.md) · [Scoring](scoring.md) · [Services and utilities](modules.md)

## App Router pages

| Route | Behavior |
| --- | --- |
| `/` | Server-rendered Signal homepage with a selected hero, discovery rails, upcoming/anticipated titles, editorial lists, releases, recommended games and optional provider news/deals. Independent bounded reads preserve usable sections during outages. |
| `/explore` | Most Anticipated, Best of Year, All-Time, New Releases and Browse by Genre. Browse is an Explore tab linked from global navigation. Rankings and category facets select bounded IDs before loading cards. Absolute Top 250 rank survives platform filtering. |
| `/search` | Normalizes text, canonical aliases, platform/genre/year/monetization, sort and page. Other search tabs can present non-game results. Unknown or unsafe records are excluded by the public projection. |
| `/game/[slug]` | Server-resolved canonical detail, artwork, score and rating evidence, description, trailers/screenshots, activity, reviews, Related Games, news, price, achievements and system requirements where supported. Record miss and dependency timeout are distinct. |
| `/developers/[slug]` | Shared developer/publisher hub with canonical names, role-aware title projection, coverage and public headings. |
| `/compare` | Select two games, load public details and compare ratings, platforms, release evidence and other available fields. |
| `/calendar` | Navigable month state, calendar display and release grouping. A valid month snapshot can preserve known entries during an upstream outage. |
| `/reviews` | Community and editorial views with suitable voting/comment affordances. Viewer state is private and removed on account changes. |
| `/lists`, `/lists/[slug]` | Browse curated/public collections and list details. Managed list identity controls update ownership. Private/owned collections have separate entry points and authorization. |
| `/library`, `/library/lists/[slug]` | Caller-only collection dashboard and owned list detail with status, rating, play time and notes. Server and client caches preserve owner scope. |
| `/profile/[username]`, `/settings` | Public profile, permitted reviews/follows/counts and current-user settings. Private Auth/profile fields never enter the public model. |
| `/news`, `/deals`, `/free-to-play` | Filtered GX-provider articles and curated store/offer data. Deal amounts, subscriptions and free-to-play classifications use available evidence. |
| `/auth/confirm`, `/reset-password` | Explicit confirmation and recovery pages with email verification code, invalid/expired-state feedback, and session transition handling. |
| `/about`, `/privacy`, `/terms` | Informational pages and data-use/disclosure guidance. |
| `/admin` | Admin shell, server-checked profile role, system overview and activity. |
| `/admin/games`, `/admin/games/new`, `/admin/games/[id]` | Search, preview and add provider/manual entries, edit metadata with revision checks, targeted refresh and controlled delete. |
| `/admin/editorial`, `/admin/editorial/new`, `/admin/editorial/[id]` | Create and edit editorial reviews, drafts, publication dates and featured state. |
| `/admin/reviews`, `/admin/users`, `/admin/providers`, `/admin/scheduler` | Review moderation, verified account views, provider budget counters and bounded job status/control. |

Page wrappers own route metadata/server data. Interactive implementations live in [components](#components), with the route file owning validity, canonical handling or its data boundary.

## Design system

| Token family | Dark | Light |
| --- | --- | --- |
| Background | `#000000` | `#f8fafc` |
| Surface / raised | `#050507` / `#111114` | `#ffffff` / `#e2e8f0` |
| Primary text | `#f0f2f5` | `#0f172a` |
| Accent | `#9d8aff` | `#6642c0` |
| Success / warning / danger | `#10b981` / `#f59e0b` / `#ef4444` | `#059669` / `#d97706` / `#dc2626` |
| Score bands | `#4ade80`, `#a3e635`, `#facc15`, `#f87171` | `#147b36`, `#42720b`, `#895d00`, `#dc2626` |

[Global CSS](../../src/app/globals.css) maps tokens to Tailwind utilities and defines responsive document surfaces and navigation. Geist handles body text, Space Grotesk headings, and Geist Mono numeric/support text where selected. Next Font loads them from the [root layout](../../src/app/layout.tsx). Theme bootstrap reads saved preference or system theme before the main render and applies the root class. Section headings use the shared gradient palette and three-second motion cycle with reduced-motion and user controls. Framer Motion applies short transitions under a global `reducedMotion="user"` policy. Transform/animation choices and CSS remain individually testable.

Desktop uses top navigation and larger grids. Narrow layouts include bottom navigation, compact filters, horizontally scrollable rails and reserved bottom/safe-area space. Game art has differentiated portrait and landscape layouts, deliberate fallback and keyboard-visible controls. The root skip link, semantic labels, form feedback, dialog focus, carousel/rail navigation, visible selection and reduced-motion checks have representative browser coverage. Coverage is fixture and route-specific.

## Client state, fetching and cache invalidation

[Providers](../../src/app/providers.tsx) creates one React Query client for the mounted application, gives queries 60-second default staleness and enables refetch-on-window-focus. Page queries can tune that policy. Public server-rendered data can seed initial state. Links and URL search params carry navigable filter, month and sort state. Client controls use local state for interaction and documented shared parsers for canonical query state.

The [client API](../../src/lib/api.ts) wraps the same-origin app endpoints and converts common response envelopes into models. Relevant client queries are invalidated after library updates, votes, comments, follow changes and profile updates. Account-scoped keys and Auth change handling remove or invalidate viewer-specific cached data at identity changes. Server caching and CDN policy are separate layers. Public game/card work can be shared across compatible callers. Private user and account data must remain scoped to the owner. [Auth hook](../../src/hooks/useAuth.tsx) · [Response policy](../../src/lib/api/response.ts)

## TypeScript contracts

The frontend contracts use camelCase, while the typed Supabase projection uses SQL field names. [Mappers](../../src/lib/db/mappers.ts) bridge row models and enforce public display policy. [Projection columns](../../src/lib/db/columns.ts) prevent full-row transfer where only a card is needed. The migration-replayed dictionary is authoritative for schema. The [Supabase types](../../src/lib/supabase/types.ts) are the application contract, with `Database`, `Json` and row/insert aliases for games, profiles, social rows, library, audit, source and mobile records.

A `Game` is the full public model with identity, lifecycle, provider/score evidence, presentation media, platform/store facts and optional activity. `GameCardData` is a narrower view used by rails and lists. `Review` and `ReviewComment` can include public author data, while viewer vote state depends on the route. `AuthUser` and `UserGame` are identity-dependent. `GameListSummary` is a paginated lightweight projection distinct from lists with full game placement. `CalendarMonthResponse` distinguishes month, sources and availability. `PaginatedResponse<T>` is used where a method declares that envelope.

## SEO and indexing

[Metadata helpers](../../src/lib/seo.ts) build canonical WWW URLs, scoped Open Graph/Twitter metadata, crawler controls, and structured data for eligible pages. Game and studio layouts resolve aliases to canonical metadata or apply appropriate missing/noindex handling. Public directory and list surfaces are kept navigable. Internal, private and low-value query variants use route-scoped directives. [Robots](../../src/app/robots.ts) advertises the canonical XML sitemap, and [the sitemap handler](../../src/app/sitemap.xml/route.ts) serves XML at request time. Route eligibility is distinct from crawl behavior or Google indexing status.

## Components

| Component | Responsibility |
| --- | --- |
| [`AdminShell`](../../src/components/AdminShell.tsx) | Admin navigation, role-gated layout and shared panel framing. |
| [`AuthModal`](../../src/components/AuthModal.tsx) | Sign-in, signup, provider OAuth, reset and confirmation entry points. |
| [`BottomNav`](../../src/components/BottomNav.tsx) | Responsive mobile navigation and active destination feedback. |
| [`CalendarClientPage`](../../src/components/CalendarClientPage.tsx) | Month navigation, provider state, layout and selected release details. |
| [`CatalogueCardArtwork`](../../src/components/CatalogueCardArtwork.tsx) | Shared cover/landscape selection, trusted fallback and image sizing. |
| [`CommentThread`](../../src/components/CommentThread.tsx) | Comment tree, composer, replies and authenticated mutations. |
| [`DeveloperClientPage`](../../src/components/DeveloperClientPage.tsx) | Studio summary and publish/develop title presentation. |
| [`EmailCodeForm`](../../src/components/EmailCodeForm.tsx) | Reusable explicit email-code input, validation and errors. |
| [`EmailConfirmation`](../../src/components/EmailConfirmation.tsx) | Confirmation code flow, resend feedback and verified state. |
| [`ExploreClientPage`](../../src/components/ExploreClientPage.tsx) | Category panels, filters, Browse and ranked result separation. |
| [`FadeInSection`](../../src/components/FadeInSection.tsx) | Section transition with declared motion policy. |
| [`FeaturedHero`](../../src/components/FeaturedHero.tsx) | Reusable featured content artwork and layout. |
| [`Footer`](../../src/components/Footer.tsx) | Site navigation, attribution and public utility links. |
| [`GXDealCard`](../../src/components/GXDealCard.tsx) | Provider deal card with valid savings and price state. |
| [`GXNewsCard`](../../src/components/GXNewsCard.tsx) | Gaming news card with external-source attribution. |
| [`GXPageNav`](../../src/components/GXPageNav.tsx) | Navigation shared by deals, news and free-offer pages. |
| [`GXServiceBadge`](../../src/components/GXServiceBadge.tsx) | Subscription and provider-service badge mapping. |
| [`GameCard`](../../src/components/GameCard.tsx) | Public card with score, lifecycle, platform and artwork variants. |
| [`GameDetailClientPage`](../../src/components/GameDetailClientPage.tsx) | Interactive game sections, media, provider data, community and library controls. |
| [`GameGrid`](../../src/components/GameGrid.tsx) | Shared responsive grid and loading/empty presentation. |
| [`HeadingMotionControl`](../../src/components/HeadingMotionControl.tsx) | User toggle for shared heading gradient motion. |
| [`HeroCarousel`](../../src/components/HeroCarousel.tsx) | Priority artwork, featured navigation and carousel controls. |
| [`HomepageClientSections`](../../src/components/HomepageClientSections.tsx) | Optional and interactive homepage rail blocks. |
| [`HomepageMostAnticipatedSection`](../../src/components/HomepageMostAnticipatedSection.tsx) | Anticipated cards with release evidence. |
| [`HomepageNewsSection`](../../src/components/HomepageNewsSection.tsx) | Homepage-focused gaming news cohort and source fallback rendering. |
| [`HorizontalScroll`](../../src/components/HorizontalScroll.tsx) | Reusable rail with scroll controls and responsive sizing. |
| [`LazySection`](../../src/components/LazySection.tsx) | Defers offscreen work until its section becomes relevant. |
| [`LibraryStatusSelector`](../../src/components/LibraryStatusSelector.tsx) | Auth-aware mutation UI for one game's library status. |
| [`ListDetailClientPage`](../../src/components/ListDetailClientPage.tsx) | List details and ranked placements with public/owned variants. |
| [`ListsClientPage`](../../src/components/ListsClientPage.tsx) | Curated and public list discovery and pagination. |
| [`MediaCarousel`](../../src/components/MediaCarousel.tsx) | Game image/trailer navigation and selected media state. |
| [`NavbarTop`](../../src/components/NavbarTop.tsx) | Top navigation, expanded search and account entry points. |
| [`NavigationProgress`](../../src/components/NavigationProgress.tsx) | Navigation feedback tied to known route transitions. |
| [`ProfileClientPage`](../../src/components/ProfileClientPage.tsx) | Public profile, activity/reviews and current-user relationship controls. |
| [`ResetPasswordClientPage`](../../src/components/ResetPasswordClientPage.tsx) | Explicit code and password update flow with recovery feedback. |
| [`ReviewCard`](../../src/components/ReviewCard.tsx) | Review content, rating, votes and discussion entry point. |
| [`ReviewForm`](../../src/components/ReviewForm.tsx) | User review form, rating and input validation. |
| [`ScoreChips`](../../src/components/ScoreChips.tsx) | Compact score, confidence and provider attribution UI. |
| [`ScrollToTop`](../../src/components/ScrollToTop.tsx) | Client scroll reset behavior on navigation. |
| [`SearchClientPage`](../../src/components/SearchClientPage.tsx) | Search filters, sort, paging, navigation state and results. |
| [`SectionHeader`](../../src/components/SectionHeader.tsx) | Shared section layout and accessible headings. |
| [`SteamReviews`](../../src/components/SteamReviews.tsx) | Cached Steam excerpts, loading and source attribution. |
| [`ThemeToggle`](../../src/components/ThemeToggle.tsx) | Light/dark preference control. |
| [`UserAvatar`](../../src/components/UserAvatar.tsx) | Profile image and fallback rendering. |
| [`ui/FilterChips`](../../src/components/ui/FilterChips.tsx) | Selectable filters and state feedback. |
| [`ui/GradientText`](../../src/components/ui/GradientText.tsx) | Shared heading gradient with reduced-motion behavior. |
| [`ui/HeroImage`](../../src/components/ui/HeroImage.tsx) | Responsive large artwork and fallback presentation. |
| [`ui/Pagination`](../../src/components/ui/Pagination.tsx) | Accessible numbered or previous/next page controls. |
| [`ui/PixelBadge`](../../src/components/ui/PixelBadge.tsx) | Compact reusable label primitive. |
| [`ui/PixelButton`](../../src/components/ui/PixelButton.tsx) | Button style variants and interaction states. |
| [`ui/PixelCard`](../../src/components/ui/PixelCard.tsx) | Reusable card frame with visual variants. |
| [`ui/PlatformIcon`](../../src/components/ui/PlatformIcon.tsx) | Platform-to-icon mapping and accessible label. |
| [`ui/SafeImage`](../../src/components/ui/SafeImage.tsx) | Image load/error fallback with safe-source behavior. |
| [`ui/ScoreRing`](../../src/components/ui/ScoreRing.tsx) | Visual score presentation without recalculating score. |
| [`ui/Skeleton`](../../src/components/ui/Skeleton.tsx) | Layout-shaped placeholders for loading states. |
| [`ui/SortDropdown`](../../src/components/ui/SortDropdown.tsx) | Select and display explicit sort state. |
| [`ui/Tabs`](../../src/components/ui/Tabs.tsx) | Shared tab controls and selection states. |
| [`ui/Toast`](../../src/components/ui/Toast.tsx) | Transient feedback provider and toast rendering. |
| [`ui/VerdictBadge`](../../src/components/ui/VerdictBadge.tsx) | Style and render mapped verdict or lifecycle label. |

## Model field index

Fields suffixed with a question mark can be omitted. Nullable and optional are separate TypeScript concepts. Serialized shapes still depend on the handler and viewer policy.

### Game

[Type definition](../../src/lib/types.ts#L33)

| Field | Type |
| --- | --- |
| `releaseDateTba?` | `boolean` |
| `releaseTiming?` | `import('./utils/release-timing').ReleaseTiming` |
| `id` | `string` |
| `slug` | `string` |
| `title` | `string` |
| `subtitle?` | `string` |
| `coverImage` | `string` |
| `headerImage` | `string` |
| `heroArtworkFallback?` | `string` |
| `heroArtworkMobileFocalPoint?` | `'right'` |
| `screenshots` | `string[]` |
| `platforms` | `Platform[]` |
| `genres` | `string[]` |
| `tags` | `string[]` |
| `developer` | `string` |
| `publisher` | `string` |
| `releaseDate` | `string` |
| `description` | `string` |
| `score` | `number` |
| `verdictLabel` | `VerdictLabel` |
| `verdictSummary` | `string` |
| `pros` | `string[]` |
| `cons` | `string[]` |
| `monetization` | `MonetizationType` |
| `performanceNotes` | `string` |
| `monetizationNotes` | `string` |
| `steamUrl?` | `string` |
| `playStoreUrl?` | `string` |
| `appStoreUrl?` | `string` |
| `steamAppId?` | `number` |
| `reviewCount` | `number` |
| `userScore?` | `number` |
| `featured?` | `boolean` |
| `trending?` | `boolean` |
| `rawgId?` | `number` |
| `isPreview?` | `boolean` |
| `previewSource?` | `"rawg" \| "igdb"` |
| `priceCurrent?` | `number` |
| `priceCurrency?` | `string` |
| `priceLowest?` | `number` |
| `priceDealUrl?` | `string` |
| `isFree?` | `boolean` |
| `currentPlayers?` | `number` |
| `peakPlayers24h?` | `number` |
| `playersUpdatedAt?` | `string` |
| `trailerUrl?` | `string` |
| `trailerThumbnail?` | `string` |
| `igdbRating?` | `number` |
| `igdbUrl?` | `string` |
| `wikipediaUrl?` | `string` |
| `wikipediaExcerpt?` | `string` |
| `metacriticUrl?` | `string` |
| `websiteUrl?` | `string` |
| `redditUrl?` | `string` |
| `steamRatingLabel?` | `string` |
| `rawgMetacritic?` | `number` |
| `rawgRating?` | `number` |
| `scoreSource?` | `string` |
| `lastEnrichedAt?` | `string` |
| `enrichmentSources?` | `string[]` |
| `hltbMain?` | `number` |
| `hltbExtras?` | `number` |
| `hltbCompletionist?` | `number` |
| `franchise?` | `string` |
| `trendingReason?` | `string` |
| `spotlightReason?` | `"Recent Release" \| "Upcoming"` |
| `isFeaturedManual?` | `boolean` |
| `isTrendingManual?` | `boolean` |
| `momentum?` | `number` |
| `isProvisional?` | `boolean` |
| `releaseStatus?` | `string` |
| `confidence?` | `number` |
| `communityScore?` | `number` |
| `criticScore?` | `number` |
| `verdictScore?` | `number` |

### Review

[Type definition](../../src/lib/types.ts#L150)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `gameId` | `string` |
| `gameSlug` | `string` |
| `gameTitle` | `string` |
| `gameCover` | `string` |
| `userId` | `string` |
| `username` | `string` |
| `displayName` | `string` |
| `userAvatar` | `string` |
| `rating` | `number` |
| `title` | `string` |
| `body` | `string` |
| `pros?` | `string[]` |
| `cons?` | `string[]` |
| `helpful` | `number` |
| `notHelpful` | `number` |
| `userVote` | `-1 \| 0 \| 1` |
| `createdAt` | `string` |
| `platform` | `Platform` |

### ReviewComment

[Type definition](../../src/lib/types.ts#L172)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `reviewId` | `string` |
| `userId` | `string` |
| `username` | `string` |
| `userAvatar` | `string` |
| `body` | `string` |
| `parentId?` | `string` |
| `createdAt` | `string` |
| `replies?` | `ReviewComment[]` |

### User

[Type definition](../../src/lib/types.ts#L184)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `username` | `string` |
| `displayName` | `string` |
| `avatar` | `string` |
| `bio` | `string` |
| `gamesReviewed` | `number` |
| `listsCreated` | `number` |
| `joinedAt` | `string` |
| `favoriteGenres` | `string[]` |
| `recentActivity` | `ActivityItem[]` |
| `followerCount?` | `number` |
| `followingCount?` | `number` |
| `libraryCount?` | `number` |

### ActivityItem

[Type definition](../../src/lib/types.ts#L200)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `type` | `"review" \| "list" \| "rating" \| "library"` |
| `gameSlug?` | `string` |
| `gameTitle?` | `string` |
| `listSlug?` | `string` |
| `listTitle?` | `string` |
| `rating?` | `number` |
| `status?` | `LibraryStatus` |
| `createdAt` | `string` |

### GameList

[Type definition](../../src/lib/types.ts#L212)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `slug` | `string` |
| `title` | `string` |
| `description` | `string` |
| `previewText` | `string` |
| `bodyText` | `string` |
| `coverImage` | `string` |
| `gameCount` | `number` |
| `games` | `Game[]` |
| `curatedBy` | `string` |
| `createdAt` | `string` |
| `tags` | `string[]` |
| `ownerId?` | `string` |
| `isPublic?` | `boolean` |
| `isSystemManaged?` | `boolean` |
| `systemKey?` | `string` |
| `managedBy?` | `string` |
| `seedVersion?` | `number` |
| `seedHash?` | `string` |
| `lastSeededAt?` | `string` |

### UserGame

[Type definition](../../src/lib/types.ts#L239)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `userId` | `string` |
| `gameId` | `string` |
| `game?` | `Game` |
| `status` | `LibraryStatus` |
| `personalRating?` | `number` |
| `hoursPlayed` | `number` |
| `notes` | `string` |
| `startedAt?` | `string` |
| `completedAt?` | `string` |
| `createdAt` | `string` |

### LibraryStats

[Type definition](../../src/lib/types.ts#L253)

| Field | Type |
| --- | --- |
| `total` | `number` |
| `wishlist` | `number` |
| `playing` | `number` |
| `completed` | `number` |
| `dropped` | `number` |
| `paused` | `number` |
| `totalHours` | `number` |
| `averageRating` | `number` |
| `genreBreakdown` | `Record<string, number>` |

### SearchFilters

[Type definition](../../src/lib/types.ts#L265)

| Field | Type |
| --- | --- |
| `query?` | `string` |
| `platform?` | `Platform \| "All"` |
| `genre?` | `string` |
| `year?` | `string` |
| `monetization?` | `MonetizationType \| "All"` |
| `sort?` | `SortOption` |
| `page?` | `number` |

### PaginatedResponse

[Type definition](../../src/lib/types.ts#L275)

| Field | Type |
| --- | --- |
| `notice?` | `string` |
| `items` | `T[]` |
| `total` | `number` |
| `page` | `number` |
| `pageSize` | `number` |
| `hasMore` | `boolean` |
| `totalIsExact?` | `boolean` |

### AuthUser

[Type definition](../../src/lib/types.ts#L285)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `email` | `string` |
| `profileId` | `string` |
| `username` | `string` |
| `displayName` | `string` |
| `avatar` | `string` |
| `role?` | `"user" \| "admin"` |

### GXDeal

[Type definition](../../src/lib/types.ts#L299)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `title` | `string` |
| `cover` | `string \| null` |
| `gameSlug?` | `string \| null` |
| `discount` | `number \| null` |
| `price` | `number \| null` |
| `originalPrice?` | `number \| null` |
| `isPromotion?` | `boolean` |
| `currency` | `string \| null` |
| `buyUrl` | `string \| null` |
| `storeName` | `string \| null` |
| `storeColor` | `string \| null` |
| `badge` | `string \| null` |
| `dealType` | `string \| null` |
| `genres` | `string[]` |
| `platforms` | `string[]` |

### GXNewsItem

[Type definition](../../src/lib/types.ts#L318)

| Field | Type |
| --- | --- |
| `id` | `number` |
| `title` | `string` |
| `image` | `string` |
| `url` | `string` |
| `publisherName` | `string` |
| `publisherFavicon` | `string` |
| `related?` | `{ name: string; url: string; icon: string }[]` |

### GXTopGame

[Type definition](../../src/lib/types.ts#L328)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `title` | `string` |
| `cover` | `string \| null` |
| `gameSlug?` | `string \| null` |
| `url` | `string \| null` |
| `serviceName` | `string \| null` |
| `serviceColor` | `string \| null` |
| `serviceTag` | `string \| null` |
| `genres` | `string[]` |
| `platforms` | `string[]` |

### GXFreeGame

[Type definition](../../src/lib/types.ts#L341)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `title` | `string` |
| `cover` | `string \| null` |
| `gameSlug?` | `string \| null` |
| `url` | `string \| null` |
| `ctaLabel` | `string \| null` |
| `genres` | `string[]` |
| `platforms` | `string[]` |

### GXMostLiked

[Type definition](../../src/lib/types.ts#L352)

| Field | Type |
| --- | --- |
| `id` | `string` |
| `title` | `string` |
| `slug` | `string` |
| `cover` | `string` |
| `url` | `string` |
| `releaseDate` | `string \| null` |
| `likes` | `number` |
| `genres` | `string[]` |

### GXCalendarGame

[Type definition](../../src/lib/types.ts#L363)

| Field | Type |
| --- | --- |
| `title` | `string` |
| `slug` | `string \| null` |
| `cover` | `string \| null` |
| `releaseDate` | `string` |
| `originalReleaseDate` | `string \| null` |
| `hotGame` | `boolean` |
| `url` | `string \| null` |
| `ctaLabel` | `string \| null` |
| `tagLabel` | `string \| null` |
| `tagColor` | `string \| null` |
| `genres` | `string[]` |
| `platforms` | `string[]` |

### GXCalendarMonthResponse

[Type definition](../../src/lib/types.ts#L380)

| Field | Type |
| --- | --- |
| `month` | `string` |
| `items` | `GXCalendarGame[]` |
| `source` | `GXCalendarSource` |
| `fetchedAt?` | `string` |

### CalendarGame

[Type definition](../../src/lib/types.ts#L387)

| Field | Type |
| --- | --- |
| `calendarReleaseWindow?` | `string` |
| `calendarOriginalReleaseDate?` | `string` |
| `calendarEntryTag?` | `string \| null` |
| `calendarEntryTagColor?` | `string \| null` |
| `calendarEntryPlatforms?` | `Platform[]` |
| `calendarEntryPlatformNames?` | `string[]` |
| `calendarUrl?` | `string \| null` |
| `calendarCtaLabel?` | `string \| null` |
| `calendarIsHot?` | `boolean` |
| `calendarHasDetailPage?` | `boolean` |

### CalendarMonthResponse

[Type definition](../../src/lib/types.ts#L400)

| Field | Type |
| --- | --- |
| `month` | `string` |
| `items` | `CalendarGame[]` |
| `gxSource` | `GXCalendarSource` |
| `gxCount` | `number` |
| `dbCount` | `number` |
| `gxFetchedAt?` | `string` |
| `unavailable?` | `boolean` |
