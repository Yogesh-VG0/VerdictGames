# Services and utilities

[Technical reference](../../DOCUMENTATION.md) · [Product and model contracts](application.md) · [Script inventory](scripts.md)

## Request and data flows

| Layer | Responsibilities and handoffs |
| --- | --- |
| App Route Handlers | Parse scope and validate request shape, call bounded service paths, choose public/private JSON or redirects, and distinguish missing data from transient dependency failure. |
| Game detail and public Steam | Canonicalize game slug, query compact catalogue fields, coalesce same-key work, reconcile external coverage, then map a public game. News, requirements and Steam excerpts share verified identity rather than fuzzy-match every child request. |
| Homepage | Select candidate pools for hero, release and community rails, apply readiness and content policy, cache independent sections, and track bounded downstream timing. Successful slices can remain available when optional calls fail. |
| Search and Explore | Normalize facets and sort, select/dedupe/rank candidate IDs with deterministic ties, paginate, then hydrate versioned public cards. Compact Explore projection is readiness-gated and maintains caller visibility. |
| Developers and Related Games | Developer reads share name/slug lookups and scoped game rows. Related Games loads bounded pools by genres, tags, franchise, developer and score. It excludes the target and reuses results for limits. |
| Public profiles, lists and reviews | Select safe projections and canonical profile identity. Viewer-sensitive reads are scoped and private. Owned/managed list regimes and authored reviews retain separate permissions. |
| Ingest and evidence | Provider adapters produce source-specific records. Identity, release and media policy validate them before write or publication. Preserve source IDs and optional/partial field semantics. |
| Certified edge | Prepared read/preview clients are staged. Origin, authority and visibility checks protect the incumbent route boundary. Visibility-reducing writes can reserve through the guarded mutation bridge after rollback. |
| Security and persistence | One client family for caller Auth, anonymous public queries and privileged server jobs. Projection maps establish the model shape. The request proxy owns origin and quota checks and never substitutes for authorization. |

## Module inventory

The production file map below records exported entry points and groups them by the responsibility described above. Test fixtures and operational command entry points are covered separately.

### `src/app`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`app/providers.tsx`](../../src/app/providers.tsx) | `Providers` |

### `src/hooks`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`hooks/useAuth.tsx`](../../src/hooks/useAuth.tsx) | `AuthProvider`, `useAuth` |
| [`hooks/useHeadingMotion.ts`](../../src/hooks/useHeadingMotion.ts) | `useHeadingMotion` |
| [`hooks/useTheme.tsx`](../../src/hooks/useTheme.tsx) | `ThemeProvider`, `useTheme` |

### `src/lib`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`admin.ts`](../../src/lib/admin.ts) | `requireAdmin` |
| [`adminEmails.ts`](../../src/lib/adminEmails.ts) | `ADMIN_EMAILS`, `isAdminEmail` |
| [`api.ts`](../../src/lib/api.ts) | `getFeaturedGame`, `getFeaturedGames`, `getTrendingGames`, `getNewReleases`, `getTopRated`, `HomepageData`, `getHomepageData`, `searchGames`, `getGameBySlug`, `getRelatedGames`, `getPersonalizedGames`, `getGameReviews`, `EditorialReview`, `getEditorialReviews`, `EditorialReviewWithGame`, `getAllEditorialReviews`, `SteamNewsArticle`, `SteamNewsData`, `SteamAchievementItem`, `SteamAchievementsData`, `getGameNews`, `getGameAchievements`, `SystemRequirementsData`, `getSystemRequirements`, `getGlobalReviews`, `SteamPlayerReview`, `SteamReviewsData`, `getSteamReviews`, `getCuratedListSummaries`, `getCuratedLists`, `getListBySlug`, `getOwnedListBySlug`, `getUserProfile`, `getUserReviews`, `getLibrary`, `updateLibraryGame`, `removeFromLibrary`, `getLibraryStats`, `submitReview`, `VoteResult`, `voteOnReview`, `getReviewComments`, `addReviewComment`, `toggleFollow`, `getCalendarGames`, `compareGames`, `getRecommendations`, `getHomepageRecommendations`, `DeveloperHub`, `getDeveloperHub`, `getUpcomingGames`, `getTopByPlatform`, `SiteStats`, `getSiteStats`, `getHomepageDeals`, `getGXDeals`, `getGXPopularNews`, `getGXNewsFeed`, `getGXTopGames`, `getGXFreeToPlay`, `getGXTopLiked`, `getGXCalendar`, `RawgListGameItem`, `RawgListResponse`, `RawgListType`, `ExploreSort`, `getRawgList` |
| [`auditLog.ts`](../../src/lib/auditLog.ts) | `AuditLogEntry`, `writeAuditLog` |
| [`nav-active.ts`](../../src/lib/nav-active.ts) | `NavSearchParamSource`, `NavPathMatchMode`, `isNavHrefActive`, `hasActiveNavHref` |
| [`reviewVotes.ts`](../../src/lib/reviewVotes.ts) | `ReviewVoteCounts`, `ReviewVoteAggregateRow`, `getReviewVoteAggregates`, `getReviewVoteCounts`, `getUserReviewVotes`, `attachReviewVoteFields` |
| [`scheduler-metadata.ts`](../../src/lib/scheduler-metadata.ts) | `parseSchedulerMetadata` |
| [`search.ts`](../../src/lib/search.ts) | `SearchBrowseTab`, `SEARCH_GENRE_OPTIONS`, `SearchGamesState`, `SearchPageState`, `DEFAULT_SEARCH_GAMES_STATE`, `DEFAULT_SEARCH_PAGE_STATE`, `expandGameSearchAlias`, `normalizeSearchGamesState`, `parseSearchPageState`, `searchGamesStateToFilters`, `buildSearchPageQueryString`, `buildSearchPagePath`, `buildSearchApiPath`, `isIndexableSearchState`, `getSearchRobotsRule`, `getSearchSeoCopy` |
| [`seo.ts`](../../src/lib/seo.ts) | `SITE_URL`, `SITE_NAME`, `HOME_TITLE`, `HOME_DESCRIPTION`, `DEFAULT_OG_IMAGE`, `buildSocialMetadata`, `serializeJsonLd`, `getGameDatePublished` |
| [`shared-nav.ts`](../../src/lib/shared-nav.ts) | `SHARED_NAV_LABELS`, `SHARED_NAV_DESTINATIONS` |
| [`theme-preference.ts`](../../src/lib/theme-preference.ts) | `Theme`, `THEME_STORAGE_KEY`, `SYSTEM_THEME_QUERY`, `readThemePreference`, `themeBootstrap` |
| [`types.ts`](../../src/lib/types.ts) | `Platform`, `MonetizationType`, `VerdictLabel`, `SortOption`, `LibraryStatus`, `Game`, `GameCardData`, `Review`, `ReviewComment`, `User`, `ActivityItem`, `GameList`, `GameListSummary`, `UserGame`, `LibraryStats`, `SearchFilters`, `PaginatedResponse`, `AuthUser`, `GXDeal`, `GXNewsItem`, `GXTopGame`, `GXFreeGame`, `GXMostLiked`, `GXCalendarGame`, `GXCalendarSource`, `GXCalendarMonthResponse`, `CalendarGame`, `CalendarMonthResponse` |
| [`utils.ts`](../../src/lib/utils.ts) | `scoreToVerdict`, `scoreColor`, `scoreColorVar`, `verdictBgClass`, `formatDate`, `truncate`, `pluralize`, `cn`, `platformShort`, `platformVariant`, `formatPrice`, `formatNumber`, `getStableYear`, `isFutureDate`, `scoreGlowClass`, `sourceLabel`, `formatTimeAgo` |

### `src/lib/admin`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`admin/seedEditorialLists.ts`](../../src/lib/admin/seedEditorialLists.ts) | `SYSTEM_LIST_MANAGER`, `SYSTEM_LIST_SEED_VERSION`, `getEditorialSeedSummaries`, `seedEditorialLists` |

### `src/lib/api`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`api/response.ts`](../../src/lib/api/response.ts) | `PRIVATE_RESPONSE_HEADERS`, `jsonPrivateOk`, `jsonOk`, `jsonError`, `jsonNotFound`, `jsonBadRequest`, `jsonUnavailable` |

### `src/lib/auth`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`auth/email-code.ts`](../../src/lib/auth/email-code.ts) | `EmailCodePurpose`, `normalizeEmailCode`, `isEmailCode`, `readConfirmationToken` |
| [`auth/own-profile.ts`](../../src/lib/auth/own-profile.ts) | `loadOwnProfile` |
| [`auth/password.ts`](../../src/lib/auth/password.ts) | `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_BYTES`, `getPasswordValidationError` |
| [`auth/username-check.ts`](../../src/lib/auth/username-check.ts) | `UsernameAvailability`, `createUsernameChecker` |
| [`auth/username.ts`](../../src/lib/auth/username.ts) | `USERNAME_RE`, `USERNAME_MIN_LENGTH`, `USERNAME_MAX_LENGTH`, `USERNAME_COLLISION_STEM_LENGTH`, `RESERVED_USERNAMES`, `normalizeUsername`, `sanitizeUsername`, `getUsernameValidationError`, `pickAvailableUsername` |

### `src/lib/db`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`db/cached-catalogue.ts`](../../src/lib/db/cached-catalogue.ts) | `IncompleteCatalogueRead`, `coalesceCatalogueRead`, `admitCataloguePayload`, `readCachedCatalogue` |
| [`db/catalog-read.ts`](../../src/lib/db/catalog-read.ts) | `retryCatalogRead` |
| [`db/columns.ts`](../../src/lib/db/columns.ts) | `GAME_CARD_COLUMNS`, `GAME_CARD_COLUMNS_WITH_DESC`, `PUBLIC_PROFILE_COLUMNS` |
| [`db/mappers.ts`](../../src/lib/db/mappers.ts) | `mapGameRow`, `mapGameRowAt`, `mapReviewRow`, `mapCommentRow`, `mapProfileRow`, `mapListRow`, `mapUserGameRow` |

### `src/lib/external`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`external/appstore.ts`](../../src/lib/external/appstore.ts) | `AppStoreResult`, `searchAppStore`, `lookupAppStoreById`, `lookupAppStoreByBundleId`, `extractAppStoreTrackId` |
| [`external/cheapshark.ts`](../../src/lib/external/cheapshark.ts) | `CheapSharkDeal`, `CheapSharkGameInfo`, `CheapSharkSearchResult`, `searchCheapShark`, `getCheapSharkGame`, `getCheapSharkDeals`, `findCheapSharkDeal`, `getStoreName`, `cheapSharkDealUrl` |
| [`external/googleplay.ts`](../../src/lib/external/googleplay.ts) | `GooglePlayAppResult`, `GooglePlaySearchResult`, `searchGooglePlay`, `getGooglePlayApp`, `browseGooglePlayCategory`, `GOOGLE_PLAY_GAME_CATEGORIES`, `extractPackageName`, `normalizeForMatch`, `titleSimilarity` |
| [`external/gx-cache.ts`](../../src/lib/external/gx-cache.ts) | `readGXDealsSnapshot`, `gxFetchWithCache`, `writeGXFeedSnapshot`, `gxFetchCalendarMonthSnapshot` |
| [`external/gx-news-cache.ts`](../../src/lib/external/gx-news-cache.ts) | `loadPublicGXNews` |
| [`external/gxcorner.ts`](../../src/lib/external/gxcorner.ts) | `GXGenre`, `GXPlatform`, `GXStore`, `GXPrice`, `GXGameDetail`, `GXHighlight`, `GXCalendarEntry`, `GXGameListEntry`, `GXDealEntry`, `GXTopLikedGame`, `GXNewsArticle`, `getGXHighlights`, `getGXCalendar`, `getGXFreeToPlay`, `getGXTopGames`, `getGXDeals`, `getGXTopLiked`, `getGXPopularNews`, `getGXNewsFeed` |
| [`external/hltb-playtime.mjs`](../../src/lib/external/hltb-playtime.mjs) | `selectHltbPlaytime`, `hltbPlaytimeFields` |
| [`external/howlongtobeat.ts`](../../src/lib/external/howlongtobeat.ts) | `fetchHLTBData` |
| [`external/igdb-record.mjs`](../../src/lib/external/igdb-record.mjs) | `igdbVerifiedReleaseFields`, `igdbEssentialRecord` |
| [`external/igdb.ts`](../../src/lib/external/igdb.ts) | `IgdbGame`, `getIgdbReleaseDates`, `IGDB_WEBSITE_CATEGORY`, `searchIgdb`, `getIgdbGameBySlug`, `resolveIgdbGameForExternalSlug`, `getIgdbGame`, `findIgdbMatch`, `getIgdbPortraits`, `extractIgdbEnrichment`, `igdbImageUrl`, `PopularityPrimitive`, `getPopularByType`, `getIgdbGamesByIds`, `getTrendingFromIgdb`, `isIgdbConfigured` |
| [`external/rawg-discovery.mjs`](../../src/lib/external/rawg-discovery.mjs) | `compactRawgGame`, `collectRawgPages` |
| [`external/rawg-snapshot.mjs`](../../src/lib/external/rawg-snapshot.mjs) | `isUpcomingSnapshot` |
| [`external/rawg.ts`](../../src/lib/external/rawg.ts) | `RawgNotFoundError`, `RawgSearchResult`, `RawgSearchResponse`, `RawgGameDetail`, `RawgScreenshot`, `RawgScreenshotsResponse`, `searchRawg`, `getRawgGame`, `getRawgScreenshots`, `RawgStoreLink`, `getRawgStoreLinks`, `RawgListItem`, `RawgListResponse`, `getRawgUpcoming`, `getRawgCommunityRanking`, `getRawgBestOfYear`, `getRawgPopularInYear`, `getRawgAllTimeTop`, `getRawgRecentReleases`, `getRawgCalendar`, `getRawgByGenre`, `extractSteamAppId`, `extractPlayStoreUrl`, `mapRawgPlatforms` |
| [`external/steam-release-evidence.mjs`](../../src/lib/external/steam-release-evidence.mjs) | `steamVerifiedFullRelease` |
| [`external/steam-reviews-api.mjs`](../../src/lib/external/steam-reviews-api.mjs) | `buildSteamReviewsUrl`, `fetchSteamReviews` |
| [`external/steam.ts`](../../src/lib/external/steam.ts) | `SteamPlayerCount`, `SteamAppDetails`, `SteamReviewSummary`, `getSteamAppDetails`, `getSteamReviewSummary`, `getSteamPlayerCount`, `extractSteamPrice`, `SystemRequirements`, `extractSystemRequirements`, `steamScoreToPercent`, `steamStoreUrl`, `SteamNewsItem`, `SteamAchievement`, `getSteamNews`, `getSteamAchievementSchema`, `getSteamGlobalAchievements`, `getSteamAchievements` |
| [`external/wikipedia.ts`](../../src/lib/external/wikipedia.ts) | `WikiSummary`, `getWikiSummary`, `findGameWikiSummary` |

### `src/lib/security`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`security/request.ts`](../../src/lib/security/request.ts) | `isMutation`, `isTrustedMutationOrigin`, `rateLimitBucket`, `safeRedirectPath`, `safeAuthOrigin` |

### `src/lib/seo`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`seo/sitemap-snapshot.mjs`](../../src/lib/seo/sitemap-snapshot.mjs) | `SITEMAP_SNAPSHOT_KEY`, `SITEMAP_CHECKPOINT_KEY`, `SITEMAP_PAGE_SIZE`, `SITEMAP_REFRESH_MS`, `SITEMAP_MAX_PATHS`, `SITEMAP_MAX_SNAPSHOT_BYTES`, `SITEMAP_TABLES`, `sitemapRowPaths`, `isCompleteSitemapSnapshot` |
| [`seo/sitemap.ts`](../../src/lib/seo/sitemap.ts) | `collectSitemapRows`, `serializeSitemap` |

### `src/lib/services`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`services/annual-list-evidence.ts`](../../src/lib/services/annual-list-evidence.ts) | `readAnnualListEvidence` |
| [`services/calendar.ts`](../../src/lib/services/calendar.ts) | `CALENDAR_REVALIDATE_SECONDS`, `CALENDAR_API_CACHE_CONTROL`, `CALENDAR_DEFAULT_LIMIT`, `CALENDAR_MAX_LIMIT`, `normalizeCalendarLimit`, `createEmptyCalendarMonthResponse`, `loadCalendarMonth` |
| [`services/catalogue-discovery-ranking.ts`](../../src/lib/services/catalogue-discovery-ranking.ts) | `projectReviewedRelease`, `projectBrowseCard`, `isBrowseTopRatedEligible`, `getBrowseTopRatedScore`, `getUpcomingMetadataScore`, `getCatalogueUpcomingTiming`, `rankCatalogueCohort` |
| [`services/catalogue-search-ranking.ts`](../../src/lib/services/catalogue-search-ranking.ts) | `rankCatalogueMatches` |
| [`services/community-ranking.ts`](../../src/lib/services/community-ranking.ts) | `readStoredCommunityRanking`, `readHomepageReleaseRanking`, `readCommunityRanking` |
| [`services/developer-directory-snapshot.mjs`](../../src/lib/services/developer-directory-snapshot.mjs) | `developerDirectoryKey`, `developerDirectoryMaxAge`, `buildDeveloperDirectory`, `isDeveloperDirectory` |
| [`services/developers.ts`](../../src/lib/services/developers.ts) | `DEVELOPER_PAGE_REVALIDATE_SECONDS`, `loadDeveloperHub` |
| [`services/explore-query.ts`](../../src/lib/services/explore-query.ts) | `CataloguePage`, `readCataloguePage` |
| [`services/explore.ts`](../../src/lib/services/explore.ts) | `sortExploreItems`, `ExplorePhase`, `loadExplore` |
| [`services/game-api-errors.ts`](../../src/lib/services/game-api-errors.ts) | `gameApiFailureReason` |
| [`services/game-detail.ts`](../../src/lib/services/game-detail.ts) | `GAME_DETAIL_REVALIDATE_SECONDS`, `GAME_DETAIL_API_CACHE_CONTROL`, `GAME_DETAIL_RAWG_ID_HEADER`, `GAME_DETAIL_SLUG_REDIRECTS`, `GAME_DETAIL_BLOCKED_SLUGS`, `GameDetailLookupResult`, `parseGameDetailRawgId`, `getGameDetailRawgIdFromHeaders`, `loadGameDetail`, `RelatedGameTarget`, `loadRelatedGameTarget` |
| [`services/gx-feeds.ts`](../../src/lib/services/gx-feeds.ts) | `GX_FEEDS_REVALIDATE_SECONDS`, `GX_FEEDS_API_CACHE_CONTROL`, `GX_NEWS_API_CACHE_CONTROL`, `loadGXDeals`, `loadHomepageDeals`, `loadGXFreeToPlay`, `loadGXTopGames` |
| [`services/homepage-budget.ts`](../../src/lib/services/homepage-budget.ts) | `homepageSignal`, `currentHomepageSignal`, `boundedHomepageRead` |
| [`services/homepage-popularity.ts`](../../src/lib/services/homepage-popularity.ts) | `ESTABLISHED_STEAM_REVIEWS`, `PLAYER_POPULARITY_MINIMUM`, `PLAYER_MOMENTUM_LOOKBACK_MS`, `selectHomepagePopularity` |
| [`services/homepage-releases.ts`](../../src/lib/services/homepage-releases.ts) | `homepageReleaseWindow`, `selectHomepageNewReleases` |
| [`services/homepage-slots.ts`](../../src/lib/services/homepage-slots.ts) | `HOMEPAGE_REPEAT_BUDGET`, `createHomepageSlots` |
| [`services/homepage-timing.ts`](../../src/lib/services/homepage-timing.ts) | `withHomepageTimings`, `startHomepagePhase`, `measureHomepagePhase` |
| [`services/homepage.ts`](../../src/lib/services/homepage.ts) | `isHomepageTrendingEligible`, `getHomepageTopRatedScore`, `isHomepageTopRatedEligible`, `isHomepageTopRatedEvergreenBackfillCandidate`, `mapHomepageHeroCard`, `fetchHeroCandidates`, `fetchHomepageTrendingCandidates`, `getHomepageRecommendationScore`, `isHomepageRecommendationEligible`, `isHomepageRecommendationDistinctCandidate`, `isHomepageRecommendationBackfillCandidate`, `fetchNewReleases`, `fetchTopRated`, `fetchHomepageTopRated`, `fetchHomepageRecommendations`, `HomepageData`, `HomepageAnticipatedGame`, `HOMEPAGE_REVALIDATE_SECONDS`, `HOMEPAGE_API_CACHE_CONTROL`, `EMPTY_HOMEPAGE_DATA`, `loadHomepageData`, `loadHomepageDataWithStatus`, `loadHomepageMostAnticipated`, `loadHomepageMostAnticipatedWithStatus`, `fetchHomepageData` |
| [`services/hybrid-catalogue-client.ts`](../../src/lib/services/hybrid-catalogue-client.ts) | `CatalogueRequest`, `CatalogueReply`, `createHybridCatalogueClient` |
| [`services/hybrid-vercel-preview.ts`](../../src/lib/services/hybrid-vercel-preview.ts) | `createVercelCataloguePreview` |
| [`services/igdbBootstrap.ts`](../../src/lib/services/igdbBootstrap.ts) | `tryInsertGameFromIgdbSlug` |
| [`services/ingest.ts`](../../src/lib/services/ingest.ts) | `IngestResult`, `IngestOptions`, `ingestGame`, `ingestMultipleGames` |
| [`services/lists.ts`](../../src/lib/services/lists.ts) | `LIST_PAGE_SIZE`, `ListSummaries`, `readListSummaries`, `loadPublicListSummaries` |
| [`services/provider-explore.ts`](../../src/lib/services/provider-explore.ts) | `loadProviderRanking` |
| [`services/public-list.ts`](../../src/lib/services/public-list.ts) | `loadPublicList`, `readOwnedList` |
| [`services/public-profile.ts`](../../src/lib/services/public-profile.ts) | `loadPublicProfile` |
| [`services/public-steam-game.ts`](../../src/lib/services/public-steam-game.ts) | `loadPublicSteamGame` |
| [`services/related-errors.ts`](../../src/lib/services/related-errors.ts) | `RelatedStage`, `RelatedDependencyError`, `relatedFailureReason`, `relatedDatabaseError` |
| [`services/related-read.ts`](../../src/lib/services/related-read.ts) | `createRelatedReadCoalescer` |
| [`services/relatedGames.ts`](../../src/lib/services/relatedGames.ts) | `RELATED_GAMES_REVALIDATE_SECONDS`, `RELATED_GAMES_API_CACHE_CONTROL`, `precomputeRelatedRankings`, `precomputeRelatedGames`, `getRelatedGamesForGame` |
| [`services/release-timing.ts`](../../src/lib/services/release-timing.ts) | `getReviewedReleaseTiming`, `readReleaseTimings`, `selectIgdbTiming` |
| [`services/reviewed-catalogue-releases.ts`](../../src/lib/services/reviewed-catalogue-releases.ts) | `reviewedCatalogueReleases`, `matchReviewedCatalogueRelease`, `reviewedPendingCatalogueReleases`, `matchReviewedPendingCatalogueRelease` |
| [`services/search.ts`](../../src/lib/services/search.ts) | `getBrowseTopRatedScore`, `isBrowseTopRatedEligible`, `SEARCH_REVALIDATE_SECONDS`, `SEARCH_API_CACHE_CONTROL`, `SEARCH_PAGE_SIZE`, `createEmptySearchResult`, `loadSearchResults` |
| [`services/sitemap.ts`](../../src/lib/services/sitemap.ts) | `loadSitemap` |
| [`services/source-game-mutation.ts`](../../src/lib/services/source-game-mutation.ts) | `sourceMutationUuid`, `sourceMutationSlug`, `dispatchSourceGameMutation`, `updateGuardedGame` |
| [`services/steam-reviews.ts`](../../src/lib/services/steam-reviews.ts) | `loadSteamReviews` |
| [`services/upcoming-search.ts`](../../src/lib/services/upcoming-search.ts) | `upcomingCard`, `mergeUpcomingCards`, `loadUpcomingSearch` |
| [`services/upcoming-snapshot.ts`](../../src/lib/services/upcoming-snapshot.ts) | `UPCOMING_SNAPSHOT_KEY`, `readCalendarUpcomingSnapshot`, `readUpcomingSnapshot`, `readCachedUpcomingSnapshot` |

### `src/lib/supabase`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`supabase/auth.ts`](../../src/lib/supabase/auth.ts) | `getAuthSupabase`, `MissingProfileError`, `getCurrentUser` |
| [`supabase/client.ts`](../../src/lib/supabase/client.ts) | `getBrowserSupabase` |
| [`supabase/index.ts`](../../src/lib/supabase/index.ts) | `getServerSupabase`, `getBrowserSupabase`, `Database`, `GameRow`, `GameInsert`, `ReviewRow`, `ListRow`, `ListItemRow`, `ProfileRow`, `GameSourceRow` |
| [`supabase/public.ts`](../../src/lib/supabase/public.ts) | `PUBLIC_SUPABASE_FETCH_TIMEOUT_MS`, `hasPublicSupabaseEnv`, `getPublicSupabase` |
| [`supabase/server.ts`](../../src/lib/supabase/server.ts) | `getServerSupabase` |
| [`supabase/types.ts`](../../src/lib/supabase/types.ts) | `Json`, `Database`, `GameRow`, `GameInsert`, `ReviewRow`, `ReviewCommentRow`, `ReviewVoteRow`, `ListRow`, `ListItemRow`, `ProfileRow`, `GameSourceRow`, `UserGameRow`, `FollowRow`, `AuditLogRow`, `AuditLogInsert`, `SteamReviewRow`, `IngestRunRow`, `MobileStoreListingRow`, `MobileStoreListingInsert` |

### `src/lib/ui`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`ui/homepage-props.ts`](../../src/lib/ui/homepage-props.ts) | `SpotlightGame`, `toHomepageCard`, `toSpotlightGame` |

### `src/lib/utils`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`utils/artwork-policy.mjs`](../../src/lib/utils/artwork-policy.mjs) | `reviewedHeroArtwork`, `matchedIgdbArtwork`, `steamLibraryHeroAsset`, `isProviderHeroArtwork`, `selectLandscapeArtwork`, `verifiedSteamLibraryHero`, `portraitPriority`, `preferExistingCover` |
| [`utils/artwork.ts`](../../src/lib/utils/artwork.ts) | `artworkTitleKey`, `isPortraitArtwork`, `artworkKind`, `PortraitCandidate`, `matchPortrait`, `portraitArtwork`, `selectCatalogueArtwork`, `catalogueGameHref` |
| [`utils/curatedLists.ts`](../../src/lib/utils/curatedLists.ts) | `isAnnualEditorialList`, `editorialListTitle`, `isUpcomingSystemManagedList`, `isUpcomingCuratedListGame`, `passesCuratedListSelection` |
| [`utils/discovery.ts`](../../src/lib/utils/discovery.ts) | `isPackagingEditionTitle`, `hasTitleDisambiguationYearSuffix`, `getDiscoveryCanonicalTitle`, `hasSupplementalDescription`, `isPrimaryDiscoveryGame`, `sanitizeDiscoveryDescription` |
| [`utils/editorial-eligibility.mjs`](../../src/lib/utils/editorial-eligibility.mjs) | `EDITORIAL_GAME_COLUMNS`, `EDITORIAL_UPCOMING_SNAPSHOT_KEY`, `ANNUAL_LIST_TARGET`, `editorialAnticipation`, `matchesEditorialAnticipation`, `annualReleaseTiming`, `selectEditorialIds`, `compareEditorialGames`, `editorialExclusion`, `withVerifiedEditorialModes` |
| [`utils/explore-filters.ts`](../../src/lib/utils/explore-filters.ts) | `EXPLORE_PAGE_SIZE`, `EXPLORE_MAX_PAGE`, `EXPLORE_GENRES`, `EXPLORE_TYPES`, `EXPLORE_PLATFORMS`, `exploreSortOptions`, `normalizeExploreSort`, `parseExploreFilters`, `exploreFilterKey` |
| [`utils/game-slug-redirects.mjs`](../../src/lib/utils/game-slug-redirects.mjs) | `GAME_DETAIL_SLUG_REDIRECTS` |
| [`utils/gameNotices.ts`](../../src/lib/utils/gameNotices.ts) | `GameNotice`, `getGameNotices` |
| [`utils/gx-calendar.ts`](../../src/lib/utils/gx-calendar.ts) | `CalendarPageState`, `ParsedCalendarPageState`, `getCalendarMonthKey`, `isValidCalendarMonthKey`, `parseCalendarPageState`, `resolveCalendarMonthKey`, `isCurrentCalendarMonth`, `isPastCalendarMonth`, `getCalendarMonthLabel`, `buildCalendarMonthOptions`, `buildCalendarPagePath`, `buildCalendarApiPath`, `getCalendarSeoCopy`, `dedupeGXCalendarGames`, `shouldHideGXCalendarEntry`, `mapGXCalendarEntry`, `filterGXCalendarEntriesByMonth`, `gxCalendarToGame`, `mergeCalendarGames` |
| [`utils/gx-offers.ts`](../../src/lib/utils/gx-offers.ts) | `readGXOffer`, `readGXEntitlement` |
| [`utils/homepageHero.ts`](../../src/lib/utils/homepageHero.ts) | `hasWideHeroArtwork`, `hasRecentHeroActivity`, `getHeroSummary`, `selectHeroDiscoveryCandidates`, `isHomepageHeroAutoCandidate`, `getHomepageHeroScore` |
| [`utils/image-loader.ts`](../../src/lib/utils/image-loader.ts) | `supportsProviderImageLoader`, `providerImageLoader`, `igdbHeroImageLoader` |
| [`utils/image-optimize.ts`](../../src/lib/utils/image-optimize.ts) | `IMAGE_PRESETS`, `isCloudinaryUrl`, `isTrustedCdnUrl`, `needsOptimization`, `buildOptimizedUrl`, `optimizeHeaderImage`, `optimizeCoverImage`, `optimizeScreenshot`, `getOptimizedImageInfo` |
| [`utils/libraryPatch.ts`](../../src/lib/utils/libraryPatch.ts) | `buildLibraryPatch` |
| [`utils/mediaReadiness.ts`](../../src/lib/utils/mediaReadiness.ts) | `hasUsableCardImage`, `isSteamLibraryCover`, `validateImageUrl`, `MEDIA_SOURCE_PRIORITY`, `getMediaSourceFromUrl`, `isMediaUpgrade`, `fetchSteamCoverViaGetItems`, `validateAndGetSteamCover`, `validateSteamCover`, `findValidCoverUrl` |
| [`utils/motion.ts`](../../src/lib/utils/motion.ts) | `preferredScrollBehavior` |
| [`utils/news-relevance.ts`](../../src/lib/utils/news-relevance.ts) | `isRelevantGamingHeadline`, `selectGamingNews` |
| [`utils/platform.ts`](../../src/lib/utils/platform.ts) | `CANONICAL_PLATFORMS`, `normalizePlatform`, `normalizePlatforms`, `PlatformFamily`, `collapsePlatforms` |
| [`utils/providerUsage.ts`](../../src/lib/utils/providerUsage.ts) | `Provider`, `recordProviderUsage`, `withProviderTracking`, `checkProviderBudget`, `getProviderUsageSummary` |
| [`utils/public-safety.mjs`](../../src/lib/utils/public-safety.mjs) | `explicitContentPostgresPattern`, `isPublicContentAllowed`, `isPublicRawgContentAllowed` |
| [`utils/publicCanonical.ts`](../../src/lib/utils/publicCanonical.ts) | `PublicCanonicalPreference`, `isLegacyStandaloneGame`, `queryExplicitlyWantsLegacyCs`, `getPublicCanonicalPreference`, `getPublicCanonicalGroup`, `pickPreferredPublicRepresentative`, `dedupePublicCanonicalRows` |
| [`utils/publicSafety.ts`](../../src/lib/utils/publicSafety.ts) | `isPublicSafeGame`, `filterPublicSafeGames`, `isPublicSafeRawgGame` |
| [`utils/quality.ts`](../../src/lib/utils/quality.ts) | `ReadinessSurface`, `isSurfaceReady`, `SectionType`, `getCriticSourceCount`, `getCommunityEvidenceSource`, `getEvidenceReviewCount`, `hasStrongCriticEvidence`, `confidenceWeightedScore`, `isStrongNewReleaseCandidate`, `getNewReleaseDiscoveryScore`, `hasStrongTopRatedEvidence`, `isQualityGame`, `filterQualityGames` |
| [`utils/recommendation-selection.ts`](../../src/lib/utils/recommendation-selection.ts) | `recommendationVariantBase`, `removeRecommendationVariants`, `diversifyRecommendations` |
| [`utils/release-status.ts`](../../src/lib/utils/release-status.ts) | `hasKnownFullRelease`, `hasUnreleasedStatus`, `hasUnavailableStatus`, `hasEarlyAccessSignal` |
| [`utils/release-timing.ts`](../../src/lib/utils/release-timing.ts) | `ReleaseTiming`, `resolveReleaseTiming`, `formatReleaseTiming`, `releaseTimingMonth`, `IgdbReleaseDate`, `selectIgdbTiming`, `compareUpcomingTiming` |
| [`utils/reviewed-release-timing.ts`](../../src/lib/utils/reviewed-release-timing.ts) | `getReviewedReleaseTiming` |
| [`utils/reviewed-upcoming-artwork.ts`](../../src/lib/utils/reviewed-upcoming-artwork.ts) | `reviewedUpcomingArtwork` |
| [`utils/score.ts`](../../src/lib/utils/score.ts) | `scoreToVerdict` |
| [`utils/scoring.ts`](../../src/lib/utils/scoring.ts) | `CommunityEvidenceSource`, `resolveCommunityEvidenceSource`, `effectiveEvidenceReviewCount`, `wilsonLowerBound`, `computeCommunityScore`, `computeCriticScore`, `computeConfidence`, `computeVerdictScore`, `getVerdictLabel`, `rawgRatingToPositiveRatio` |
| [`utils/searchGenre.ts`](../../src/lib/utils/searchGenre.ts) | `searchGenrePredicate` |
| [`utils/slug-format.mjs`](../../src/lib/utils/slug-format.mjs) | `slugify` |
| [`utils/slugify.ts`](../../src/lib/utils/slugify.ts) | `slugify`, `normalizeTitle`, `titlesMatch` |
| [`utils/trending.ts`](../../src/lib/utils/trending.ts) | `isPremiumTrendingCandidate`, `isAcceptableTrendingCandidate`, `getPublicTrendingScore`, `hasBrowseTrendingSignal`, `getPlayerGrowthEvidence`, `getPlayerGrowthLabelExpiry`, `getPlayerGrowthRank`, `preferTrendingMomentumPool`, `getFreshPlayerSignals` |

### `src/proxy.ts`

| Module | Exported interfaces, functions and constants |
| --- | --- |
| [`proxy.ts`](../../src/proxy.ts) | `proxy`, `config` |
