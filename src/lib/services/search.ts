import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { disputedSteamEdition } from '../utils/steam-identity.mjs';
import { createRelatedReadCoalescer } from './related-read';
import { compactPublicCache } from './compact-public-cache';
import { editionPlatforms } from '@/lib/utils/reviewed-nintendo-release.mjs';
import { previewVerdict } from '@/lib/utils/preview-evidence';
import { getUpcomingMetadataScore, projectBrowseCard, projectReviewedRelease, rankCatalogueCohort } from "@/lib/services/catalogue-discovery-ranking";

import { unstable_rethrow } from "next/navigation";
import { matchesChartFilters } from "@/lib/utils/chart-filters.mjs";
import { DEFAULT_SEARCH_GAMES_STATE, ACTIVITY_MODES, chartFor, discoveryScopeError, expandGameSearchAlias, hasDiscoveryScope, matchesChartPage, searchGamesStateToFilters, type SearchGamesState } from "@/lib/search";
import { GAME_CARD_COLUMNS_WITH_DESC } from "@/lib/db/columns";
import { mapGameRow } from "@/lib/db/mappers";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import type { Game, PaginatedResponse, Platform } from "@/lib/types";
import type { GameRow } from "@/lib/supabase/types";
import { isPrimaryDiscoveryGame } from "@/lib/utils/discovery";
import { getPlayerGrowthEvidence } from "@/lib/utils/trending";
import { isPublicSafeGame, isPublicSafeRawgGame } from "@/lib/utils/publicSafety";
import { slugify } from "@/lib/utils/slugify";
import { isFutureDate } from "@/lib/utils";
import {searchGenrePredicate} from '@/lib/utils/searchGenre';
import { hasUnavailableStatus } from "@/lib/utils/release-status";
import { movedReleases } from '@/lib/utils/store-release-history.mjs';
import { reviewedCatalogueReleases, reviewedPendingCatalogueReleases } from './reviewed-catalogue-releases';
import { applyPublishedIgdb, applyPublishedSteamCover, readEdgePreparedBrowse, usesEdgePreparedBrowse,
  type PublishedBrowseIdentity } from './edge-prepared-browse';
import { selectPublicPopularity } from './homepage-popularity';
import { measureBrowsePhase } from './homepage-timing';
import { evidenceRevision } from './evidence-revision';
import { removedSteamOffers, reviewedDelistedOffers, reviewedExpiredFreeIds, reviewedPaidIds, reviewedPlatformGames } from '@/lib/utils/reviewed-game-metadata.mjs';

export { getBrowseTopRatedScore, isBrowseTopRatedEligible } from "@/lib/services/catalogue-discovery-ranking";

export const SEARCH_REVALIDATE_SECONDS = 300;
// Membership of these ranked lists follows daily imports. Card fields that
// change more often are read separately, so avoid ranking the catalogue every
// five minutes. Trending keeps its own five-minute window.
const RANKED_POOL_REVALIDATE_SECONDS = 1800;
export const SEARCH_API_CACHE_CONTROL = `s-maxage=${SEARCH_REVALIDATE_SECONDS}, stale-while-revalidate=300`;
export const SEARCH_PAGE_SIZE = 24;
const SEARCH_RESULTS_CACHE_NAMESPACE = "search-results-v20";
// Ranking and eligibility need evidence and safety metadata, not display copy,
// prices or hero flags. Hydrate full card fields only for the visible page.
const BROWSE_POOL_COLUMNS = GAME_CARD_COLUMNS_WITH_DESC.split(',').filter(column => ![
  'subtitle', 'header_image', 'verdict_summary', 'price_current', 'price_currency',
  'price_deal_url', 'price_lowest', 'featured', 'is_featured_manual',
  'steam_rating_label', 'updated_at',
].includes(column)).join(',');
// Recently Added needs no description-length quality gate. The existing
// maintained classifier contains the same public-safety/primary-game checks.
// Keep the original source cohort and ranking inputs; load display fields only
// for a visible page. NULL classifications take the original full-row path.
const RECENT_POOL_COLUMNS = [
  'id','title','cover_image','release_date','created_at','steam_app_id',
  'review_count','steam_total_count','rawg_rating','score_source','user_score',
  'score','verdict_score','confidence','current_players','players_updated_at','is_provisional',
  'verdict_label','release_status','developer','publisher','explore_primary_safe',
].join(',');
// The unfiltered Relevance cohort only needs ranking inputs and canonical
// identity. Read display copy for visible cards and classifier-null rows.
const RELEVANCE_POOL_COLUMNS = RECENT_POOL_COLUMNS + ',franchise,momentum';
const UPCOMING_POOL_COLUMNS = [
  'id','slug','title','cover_image','header_image','platforms','genres','tags','developer','publisher','franchise',
  'release_date','release_status','monetization','rawg_id','igdb_id','steam_app_id','score','verdict_score',
  'confidence','review_count','current_players','explore_primary_safe',
].join(',');
const NEWEST_EVIDENCE_COLUMNS = ',rawg_id,igdb_id';
// Literal date bounds let PostgreSQL use the existing release-date index.
// Each interval covers a roughly similar share of the historical catalogue.
const NEWEST_RELEASE_BOUNDARIES = [
  '2025-09-01', '2022-12-01', '2020-10-01', '2018-08-01',
  '2016-07-01', '2014-02-01', '2010-04-01', '2004-05-01',
];

export function createEmptySearchResult(page: number): PaginatedResponse<Game> {
  return {
    items: [],
    total: 0,
    page,
    pageSize: SEARCH_PAGE_SIZE,
    hasMore: false,
    totalIsExact: true,
  };
}

// Resolve filters once, then reuse them for the narrow cohort and bounded reads.
// A wrapped builder avoids accidentally executing its Promise-like query here.
function createSearchQueryFactory(state: SearchGamesState, filterOnly = false) {
  const {query:q, platform, genre, year, monetization, sort} = state;
  const supabase = getPublicSupabase();
  let mobileIds: Promise<string[]> | undefined;
  const today = new Date().toISOString().slice(0, 10);
  const recentlyAddedReleaseCutoff = new Date();
  recentlyAddedReleaseCutoff.setUTCFullYear(recentlyAddedReleaseCutoff.getUTCFullYear() - 5);
  const recentlyAddedReleaseCutoffStr = recentlyAddedReleaseCutoff.toISOString().slice(0, 10);
  return async (columns: string, signal: AbortSignal, ids?: string[]) => {
    let query = supabase.from("games").select(columns);
    if (!q) query = query.or("explore_primary_safe.eq.true,explore_primary_safe.is.null");

    let scopedIds = ids;

    if (q) {
      const currentCounterStrike = q.toLowerCase() === 'counter strike 2' ? ',steam_app_id.eq.730,title.ilike.%Counter-Strike 2%' : '';
      const canonical = slugify(q);
      const exactSlug = /^[a-z0-9-]{2,100}$/.test(canonical) ? `,slug.eq.${canonical}` : '';
      query = query.or(`title.ilike.%${q}%,developer.ilike.%${q}%,publisher.ilike.%${q}%${currentCounterStrike}${exactSlug}`);
    }

    if (platform && platform !== "All") {
      const platformFamilies: Record<string, string[]> = {
        "PlayStation 5": ["PlayStation 5", "PlayStation 4"],
        "Xbox Series X|S": ["Xbox Series X|S", "Xbox One"],
        "Nintendo Switch": ["Nintendo Switch", "Nintendo Switch 2"],
      };
      const platformAliases: Record<string, string> = {
        playstation: "PlayStation 5",
        ps5: "PlayStation 5",
        ps4: "PlayStation 5",
        xbox: "Xbox Series X|S",
        switch: "Nintendo Switch",
        mac: "macOS",
        macos: "macOS",
      };
      const resolvedPlatform = platformAliases[platform.toLowerCase()] ?? platform;
      const mobileStoreMap: Record<string, string> = {
        Android: "google_play",
        iOS: "app_store",
      };
      const storeName = mobileStoreMap[resolvedPlatform];

      if (storeName) {
        mobileIds ??= (async () => {
          const { data: verifiedIds, error } = await measureBrowsePhase('browse_database', () => supabase
            .from("mobile_store_listings")
            .select("game_id")
            .eq("store", storeName)
            .eq("is_verified", true).abortSignal(signal));
          if (error) throw error;
          return (verifiedIds ?? []).map((row: {game_id:string}) => row.game_id);
        })();
        const verifiedIds = await mobileIds;

        if (verifiedIds.length > 0) {
          const verifiedSet = new Set(verifiedIds);
          scopedIds = ids ? ids.filter(id => verifiedSet.has(id)) : verifiedIds;
        } else {
          query = query.contains("platforms", [resolvedPlatform]);
        }
      } else {
        const family = platformFamilies[resolvedPlatform];
        const platforms = family ?? [resolvedPlatform];
        const changed = reviewedPlatformGames.filter(game =>
          platforms.some(value => game.platforms.includes(value)) !== platforms.some(value => game.previous.includes(value)));
        const match = platforms.map(candidate => `platforms.cs.{${candidate}}`).join(',');
        if (changed.length) {
          const admitted = changed.filter(game => platforms.some(value => game.platforms.includes(value))).map(game => game.id);
          query = query.or(`and(or(${match}),id.not.in.(${changed.map(game => game.id).join(',')}))${admitted.length ? `,id.in.(${admitted.join(',')})` : ''}`);
        } else if (family) {
          query = query.or(match);
        } else {
          query = query.contains('platforms', [resolvedPlatform]);
        }
      }
    }

    if (genre) {
      query = query.or(searchGenrePredicate(genre));
    }

    if (year && !(ids && chartFor(sort))) {
      const incoming = movedReleases.filter(item => item.full?.startsWith(String(year)));
      const outgoing = movedReleases.filter(item => item.previous?.startsWith(String(year)));
      const original = (item: typeof movedReleases[number]) =>
        `and(id.eq.${item.id},slug.eq.${item.slug},steam_app_id.eq.${item.app},rawg_id.eq.${item.rawg},release_date.eq.${item.previous},or(release_status.is.null,release_status.in.(early_access,early-access,released)))`;
      if (incoming.length) query = query.or([`and(release_date.gte.${year}-01-01,release_date.lte.${year}-12-31)`, ...incoming.map(original)].join(','));
      else query = query.gte("release_date", `${year}-01-01`).lte("release_date", `${year}-12-31`);
      for (const item of outgoing) query = query.or(`id.neq.${item.id},slug.neq.${item.slug},steam_app_id.is.null,steam_app_id.neq.${item.app},rawg_id.is.null,rawg_id.neq.${item.rawg},release_date.neq.${item.previous},release_status.not.in.(early_access,early-access,released)`);
    }

    if (monetization && monetization !== "All") {
      const reviewed = reviewedPaidIds.join(',');
      const { slug, app } = disputedSteamEdition;
      if (monetization !== 'Unknown')
        query = query.or(`slug.neq.${slug},steam_app_id.is.null,steam_app_id.neq.${app}`);
      if (monetization === 'Free') {
        query = query.eq('monetization', 'Free').or(`id.not.in.(${reviewed}),is_free.not.is.false`)
          .not('id', 'in', `(${reviewedExpiredFreeIds.join(',')})`);
        for (const {id, slug, app} of removedSteamOffers)
          query = query.or(`id.neq.${id},slug.neq.${slug},steam_app_id.is.null,steam_app_id.neq.${app}`);
        for (const {id, slug, app} of reviewedDelistedOffers)
          query = query.or(`id.neq.${id},slug.neq.${slug},steam_app_id.is.null,steam_app_id.neq.${app},is_free.not.is.false`);
      } else if (monetization === 'Unknown') {
        const conflicts = reviewedDelistedOffers.map(({id, slug, app}) =>
          `and(id.eq.${id},slug.eq.${slug},steam_app_id.eq.${app},monetization.eq.Free,is_free.is.false)`);
        conflicts.push(`and(slug.eq.${slug},steam_app_id.eq.${app})`);
        for (const {id, slug, app} of removedSteamOffers)
          conflicts.push(`and(id.eq.${id},slug.eq.${slug},steam_app_id.eq.${app},monetization.eq.Free)`);
        query = query.or(['monetization.eq.Unknown', ...conflicts].join(','));
      } else if (monetization === 'Paid') {
        query = query.or(`monetization.eq.Paid,and(monetization.eq.Free,is_free.is.false,id.in.(${reviewed})),and(monetization.eq.Free,id.in.(${reviewedExpiredFreeIds.join(',')}))`);
      } else {
        query = query.eq('monetization', monetization);
      }
    }

    if (filterOnly && scopedIds) return { query: query.in('id', scopedIds) };

    switch (sort) {
      case "newest":
        query = query
          .lte("release_date", today)
          .or(`release_status.in.(released,"full release",full_release,full-release),slug.in.(${reviewedCatalogueReleases.map(game=>game.slug).join(',')})`)
          .not("cover_image", "is", null)
          .neq("cover_image", "")
          .order("release_date", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "upcoming":
        query = query
          .or(`release_date.gt.${today},release_status.in.(upcoming,unreleased,announced,coming_soon,coming-soon,tba,early_access,early-access),and(explore_early_access.eq.true,or(release_status.is.null,release_status.not.in.(released,full_release,full-release,"full release"))),slug.in.(${reviewedPendingCatalogueReleases.map(game=>game.slug).join(',')})`)
          .not("cover_image", "is", null)
          .neq("cover_image", "");
        // Hydration indexes every row by ID, then sorts the complete cohort.
        // Only the unscoped, paginated query needs a database sort.
        if (!ids) query = query.order("release_date", { ascending: true }).order("id", { ascending: true });
        break;
      case "recently-added":
        query = query
          .not("release_date", "is", null)
          .gte("release_date", recentlyAddedReleaseCutoffStr)
          .lte("release_date", today)
          .not("cover_image", "is", null)
          .neq("cover_image", "")
          .gt("score", 0)
          .or("is_provisional.is.null,is_provisional.eq.false")
          .neq("verdict_label", "COMING SOON")
          .order("created_at", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "top-rated":
        query = query
          .not("cover_image", "is", null)
          .neq("cover_image", "")
          .order("verdict_score", { ascending: false, nullsFirst: false })
          .order("confidence", { ascending: false, nullsFirst: false })
          .order("score", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "highest-rated":
      case "most-reviewed":
      case "hidden-gems":
      case "catalogue-rank":
        query = query.not("cover_image", "is", null).neq("cover_image", "");
        break;
      case "trending":
        query = query
          .not("cover_image", "is", null)
          .neq("cover_image", "")
          .not("players_updated_at", "is", null)
          .gte("players_updated_at", new Date(Date.now() - 7 * 86400000).toISOString())
          .gte("current_players", 100)
          .gte("momentum", 0.0399)
          .order("is_trending_manual", { ascending: false, nullsFirst: false })
          .order("trending", { ascending: false, nullsFirst: false })
          .order("current_players", { ascending: false, nullsFirst: false })
          .order("momentum", { ascending: false, nullsFirst: false })
          .order("verdict_score", { ascending: false, nullsFirst: false })
          .order("review_count", { ascending: false, nullsFirst: false })
          .order("id", { ascending: true });
        break;
      default:
        if (q) {
          query = query
            .order("verdict_score", { ascending: false, nullsFirst: false })
            .order("score", { ascending: false })
            .order("id", { ascending: true });
        } else {
          query = query
            .gte("review_count", 10)
            .gte("score", 55)
            .not("cover_image", "is", null)
            .neq("cover_image", "")
            .order("trending", { ascending: false, nullsFirst: false })
            .order("verdict_score", { ascending: false, nullsFirst: false })
            .order("release_date", { ascending: false })
            .order("id", { ascending: true });
        }
        break;
    }

    if (scopedIds) query = query.in('id', scopedIds);
    return {query};
  };
}

async function hydrateBrowseCohort(
  createQuery: ReturnType<typeof createSearchQueryFactory>,
  ids: string[], columns: string, signal: AbortSignal,
): Promise<GameRow[]> {
  const rows = new Map<string, GameRow>();
  let cursor = 0;
  const worker = async () => {
    while (cursor < ids.length) {
      signal.throwIfAborted();
      // 200 percent-encoded UUIDs alone consume ~7.8 KB. The select list
      // and filters then exceed the gateway request-line limit (HTTP 414).
      // Keep the same cohort and concurrency, with room for filter predicates.
      const batch = ids.slice(cursor, cursor += 125);
      const {query} = await createQuery(columns, signal, batch);
      const started = performance.now();
      const {data, error} = await measureBrowsePhase('browse_database', () => query.abortSignal(signal)) as unknown as {data:GameRow[]|null; error:unknown};
      if (error) {
        console.warn('[Search] cohort hydration failed', {rows:batch.length, ms:Math.round(performance.now()-started), deadlineExpired:signal.aborted});
        throw error;
      }
      for (const row of data ?? []) rows.set(row.id, row);
    }
  };
  await Promise.all([worker(), worker()]);
  return ids.flatMap(id => rows.has(id) ? [rows.get(id)!] : []);
}

async function readNewestCohortIds(
  createQuery: ReturnType<typeof createSearchQueryFactory>, limit: number, signal: AbortSignal,
) {
  const ids: string[] = [];
  const readBand = async (band: number) => {
    signal.throwIfAborted();
    let { query } = await createQuery('id', signal);
    const lower = NEWEST_RELEASE_BOUNDARIES[band];
    const upper = NEWEST_RELEASE_BOUNDARIES[band - 1];
    if (lower) query = query.gte('release_date', lower);
    if (upper) query = query.lt('release_date', upper);
    const { data, error } = await measureBrowsePhase('browse_database', () => query.limit(limit).abortSignal(signal));
    if (error) throw error;
    return ((data ?? []) as unknown as { id: string }[]).map(row => row.id);
  };

  // Advance newest first. Two indexed bands can run concurrently, and only
  // the existing 500-ID prefix is hydrated. A failed band invalidates the read.
  for (let band = 0; band <= NEWEST_RELEASE_BOUNDARIES.length && ids.length < limit; band += 2) {
    const indexes = band < NEWEST_RELEASE_BOUNDARIES.length ? [band, band + 1] : [band];
    const rows = await Promise.all(indexes.map(readBand));
    ids.push(...rows.flat());
  }
  const selected = ids.slice(0, limit);
  if (new Set(selected).size !== selected.length) throw new Error('Newest source changed during the read');
  return selected;
}

interface RankedBrowsePool { ids:string[]; totalIsExact:boolean; cards?:Game[]; observedAt?:number }
async function fetchSearchResults(state:SearchGamesState,poolOnly:true):Promise<RankedBrowsePool>;
async function fetchSearchResults(state:SearchGamesState,poolOnly?:false):Promise<PaginatedResponse<Game>>;
async function fetchSearchResults(state: SearchGamesState,poolOnly=false): Promise<PaginatedResponse<Game>|RankedBrowsePool> {
  const { query: q, platform, genre, year, monetization, sort, page } = state;

  if (!hasPublicSupabaseEnv()) {
    return poolOnly?{ids:[],totalIsExact:true}:createEmptySearchResult(page);
  }

  if(!poolOnly && !q && platform==='All' && !genre && !year && monetization==='All') {
    return readRankedBrowsePage(state, await readRankedBrowsePool(sort, browseFreshnessWindow(sort)));
  }

  const isRelevanceWithQuery = sort === "relevance" && Boolean(q);
  const isTopRated = sort === "top-rated";
  const isTrendingSort = sort === "trending";
  const isNewest = sort === "newest";
  const isUpcoming = sort === "upcoming";
  const isRecentlyAdded = sort === "recently-added";
  const compactRecentPool = poolOnly && isRecentlyAdded && !q;
  const compactRelevancePool = poolOnly && sort === 'relevance' && !q;
  const usesStoredClassification = compactRecentPool || compactRelevancePool || isUpcoming;
  const start = (page - 1) * SEARCH_PAGE_SIZE;
  // Rank a stable finite cohort before pagination. Growing the pool with page
  // number promoted later candidates into earlier pages and repeated games.
  // Preserve the original first-page query budgets instead of widening every
  // cold sort to 1,000 rows. The same cohort is reused for every page.
  const requestedLimit = compactRelevancePool ? 300 : isRelevanceWithQuery ? 150
    : isRecentlyAdded ? 1000 : isTrendingSort ? 750
      : isTopRated || isNewest || isUpcoming ? 500 : 150;
  // RLS may prevent a substring search from using trigrams. Match only the
  // ordered IDs in the covering index, then recheck the original predicates
  // and visibility on the bounded card read.
  const boundedCohort = isRelevanceWithQuery ||
    (requestedLimit > 200 && !compactRecentPool && !compactRelevancePool && !isUpcoming);
  const createQuery = createSearchQueryFactory(state);
  const controller = new AbortController();
  // Abort the pool's own database work before the caller falls back.
  // Other catalogue sorts keep their original budget.
  const signal = AbortSignal.any([AbortSignal.timeout(isUpcoming ? 4000 : 10_000), controller.signal]);
  const columns = compactRecentPool ? RECENT_POOL_COLUMNS : compactRelevancePool ? RELEVANCE_POOL_COLUMNS
    : isUpcoming ? UPCOMING_POOL_COLUMNS
    : (poolOnly ? BROWSE_POOL_COLUMNS : GAME_CARD_COLUMNS_WITH_DESC) + (isNewest ? NEWEST_EVIDENCE_COLUMNS : '');
  let data: GameRow[] | null;
  let returnedCount: number;
  let phase = 'initial-query';
  const started = performance.now();
  try {
    const unfilteredNewest = poolOnly && isNewest && !q && platform === 'All' && !genre && !year && monetization === 'All';
    if (unfilteredNewest && process.env.CATALOGUE_INDEXED_NEWEST_ENABLED !== 'true') {
      const ids = await readNewestCohortIds(createQuery, requestedLimit, signal);
      returnedCount = ids.length;
      phase = 'hydrate';
      data = await hydrateBrowseCohort(createQuery, ids, columns, signal);
      if (data.length !== ids.length) throw new Error('Newest cohort changed during hydration');
    } else if (isUpcoming && process.env.VERDICT_SUPABASE_DISCOVERY === '1' && (await import('./homepage-isr')).verifiedVercelHome()) {
      const ids = await (await import('./public-discovery')).upcomingCandidateIds();
      phase = 'hydrate';
      // Each batch reapplies the original predicates, filters and visibility.
      data = (await hydrateBrowseCohort(createQuery, ids, columns, signal))
        .sort((a,b) => (a.release_date ?? '9999').localeCompare(b.release_date ?? '9999') || a.id.localeCompare(b.id)).slice(0, requestedLimit);
      returnedCount = data.length;
    } else {
      const {query} = unfilteredNewest
        ? { query: getPublicSupabase().rpc('newest_browse_ids', {
          p_day: new Date().toISOString().slice(0, 10),
          p_reviewed_slugs: reviewedCatalogueReleases.map(game => game.slug),
        }).order('release_date', { ascending: false }).order('id') }
        : await createQuery(boundedCohort ? 'id' : columns, signal);
      const result = await measureBrowsePhase<unknown>('browse_database', () =>
        query.range(0, requestedLimit - 1).abortSignal(signal)) as {data:GameRow[]|null; error:unknown};
      if (result.error) throw result.error;
      returnedCount = result.data?.length ?? 0;
      phase = 'hydrate';
      data = boundedCohort
        ? await hydrateBrowseCohort(createQuery, (result.data ?? []).map(row => row.id), columns, signal)
        : result.data;
      if (isRelevanceWithQuery && data?.length !== returnedCount)
        throw new Error('Search cohort changed during hydration');
    }
    if (usesStoredClassification) {
      const unclassified=(data || []).filter(row=>{
        const classifier=(row as GameRow & {explore_primary_safe?:boolean|null}).explore_primary_safe;
        return typeof classifier!=='boolean' || isUpcoming && classifier && getUpcomingMetadataScore(row)<2;
      }).map(row=>row.id);
      if(unclassified.length){
        phase='classification-fallback';
        const fullRows=await hydrateBrowseCohort(createQuery,unclassified,isUpcoming?'id,description':BROWSE_POOL_COLUMNS,signal);
        const byId=new Map(fullRows.map(row=>[row.id,row]));
        const missing=new Set(unclassified);
        data=(data || []).flatMap(row=>missing.has(row.id)?byId.has(row.id)?[{...row,...byId.get(row.id)!}]:[]:[row]);
      }
    }
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error &&
      typeof error.code === 'string' && /^(?:[A-Z0-9]{5}|PGRST\d{3})$/.test(error.code) ? error.code : undefined;
    console.warn('[Search] catalogue read failed', {sort, phase, code, ms:Math.round(performance.now()-started), deadlineExpired:signal.aborted});
    controller.abort();
    throw error;
  }
  let totalIsExact = returnedCount < requestedLimit && (data?.length ?? 0) === returnedCount;

  const observedNow = Date.now();
  let rows = rankCatalogueCohort(data ?? [], state, usesStoredClassification, observedNow);
  const filteredTotal = rows.length;

  if (poolOnly) return {
    ids: rows.map(row => row.id), totalIsExact,
    ...(isTrendingSort || isNewest || isTopRated ? { observedAt: observedNow } : {}),
    ...(isUpcoming ? { cards: rows.map(row => projectBrowseCard(row, sort, observedNow)) } : {}),
  };
  rows = rows.slice(start, start + SEARCH_PAGE_SIZE);
  const games = rows.map(row => projectBrowseCard(row, sort, observedNow));
   let total = filteredTotal;

  const noFilters = platform === "All" && !genre && !year && monetization === "All";
  const allowPreviewFallback = process.env.NODE_ENV !== 'production' && sort === "relevance" && q.length >= 2 && page === 1 && noFilters;
  if (total === 0 && allowPreviewFallback) {
    try {
      const { searchRawg, mapRawgPlatforms } = await import("@/lib/external/rawg");
      const rawgResults = await measureBrowsePhase('browse_provider', () => searchRawg(q, 1, 5));
      const seenIds = new Set<number>();
      const existingSlugs = new Set(games.map(game => game.slug));

      if (rawgResults.results.length > 0) {
        for (const rawgGame of rawgResults.results) {
          if (!isPublicSafeRawgGame(rawgGame) || !isPrimaryDiscoveryGame({title:rawgGame.name,description:''})) continue;
          if (seenIds.has(rawgGame.id) || existingSlugs.has(rawgGame.slug)) {
            continue;
          }

          const upcoming=!rawgGame.released || isFutureDate(rawgGame.released);
          games.push({
            id: `rawg-${rawgGame.id}`,
            rawgId: rawgGame.id,
            slug: rawgGame.slug,
            title: rawgGame.name,
            coverImage: rawgGame.background_image ?? "",
            headerImage: rawgGame.background_image ?? "",
            screenshots: (rawgGame.short_screenshots ?? []).map((s) => s.image),
            platforms: editionPlatforms(rawgGame, mapRawgPlatforms(rawgGame.platforms)) as Platform[],
            genres: (rawgGame.genres ?? []).map((g) => g.name),
            tags: (rawgGame.tags ?? []).slice(0, 6).map((t) => t.name),
            developer: "",
            publisher: "",
            releaseDate: rawgGame.released ?? "",
            description: "",
            ...previewVerdict(upcoming),
            verdictSummary: "",
            pros: [],
            cons: [],
            monetization: "Unknown",
            performanceNotes: "",
            monetizationNotes: "",
            reviewCount: rawgGame.ratings_count ?? 0,
            rawgRating: rawgGame.rating,
            rawgMetacritic: rawgGame.metacritic ?? undefined,
            isProvisional:upcoming,
            releaseStatus:upcoming?'upcoming':undefined,
            subtitle: "",
          });
          existingSlugs.add(rawgGame.slug);
          seenIds.add(rawgGame.id);
        }

        total = games.length;
        totalIsExact = false;
      }
    } catch (error) {
      console.warn("[search-service] RAWG preview fallback failed:", error);
    }
  }

  return {
    items: games,
    total,
    page,
    pageSize: SEARCH_PAGE_SIZE,
    hasMore: start + SEARCH_PAGE_SIZE < total,
    totalIsExact,
  };
}

// Cache ordered IDs. Share simultaneous builds in this process and never
// retain settled work in memory. Scoped searches have many possible keys.
const pendingBrowsePools = new Map<string, Promise<RankedBrowsePool>>();
function readSharedBrowsePool(scope: SearchGamesState, window?: number): Promise<RankedBrowsePool> {
  const key = JSON.stringify([scope, window]);
  const pending = pendingBrowsePools.get(key);
  if (pending) return pending;
  if (pendingBrowsePools.size >= 24) return fetchSearchResults(scope, true);
  const read = fetchSearchResults(scope, true).finally(() => { pendingBrowsePools.delete(key); });
  pendingBrowsePools.set(key, read);
  return read;
}
// Bind cached callbacks. Next adds their minified source to the key otherwise,
// which gives the page and API route separate copies and drops both on deploy.
const buildRankedBrowsePool = async (sort: SearchGamesState['sort'], window?: number) => {
  if (!['relevance','newest','upcoming','recently-added','top-rated','trending'].includes(sort)) throw new Error('Invalid public browse sort');
  return readSharedBrowsePool({ query: '', platform: 'All', genre: '', year: '', monetization: 'All', sort, page: 1 }, window);
};
const readRankedPool = compactPublicCache(buildRankedBrowsePool.bind(null), ['public-browse-ranked-ids-v18', evidenceRevision],
  { revalidate: RANKED_POOL_REVALIDATE_SECONDS, tags: ['public-search'] });
const readActivityPool = compactPublicCache(buildRankedBrowsePool.bind(null), ['public-browse-activity-ids-v1', evidenceRevision],
  { revalidate: SEARCH_REVALIDATE_SECONDS, tags: ['public-search'] });
const readRankedBrowsePool = (sort: SearchGamesState['sort'], window?: number) =>
  (sort === 'trending' ? readActivityPool : readRankedPool)(sort, window);

export async function readPublicationBrowseOrder(sort: 'newest' | 'top-rated') {
  const fresh = (time?: number) => time !== undefined && time <= Date.now() && Date.now() - time <= 15 * 60_000;
  const cached = await readRankedBrowsePool(sort);
  const pool = fresh(cached.observedAt) ? cached : await readRankedBrowsePool(sort, Math.floor(Date.now() / 900_000));
  const { ids, totalIsExact, observedAt } = pool;
  if (!fresh(observedAt)) {
    throw new Error('The incumbent Browse cohort is stale');
  }
  return { sort, ids, totalIsExact, observedAt };
}

function browseFreshnessWindow(sort: SearchGamesState['sort']): number | undefined {
  // Next can return stale data during background revalidation. A new key
  // forces a bounded foreground read when the Trending window changes.
  return sort === 'trending' ? Math.floor(Date.now() / (SEARCH_REVALIDATE_SECONDS * 1000)) : undefined;
}

const readScopedBrowsePool = compactPublicCache(
  readSharedBrowsePool.bind(null),
  ['scoped-browse-ranked-ids-v3', evidenceRevision],
  { revalidate: RANKED_POOL_REVALIDATE_SECONDS, tags: ['public-search'] },
);

function rankingProof(items:readonly {id:string}[]) {
  const proof=items.map(item=>(item as {proof?:readonly number[]}).proof);
  return proof.some(Boolean)?proof:undefined;
}

export async function readRankedCards(platform: string, page: number, size: number) {
  const { readVerdictRanks } = await import('./edge-prepared-browse');
  const { verifiedVercelHome } = await import('./homepage-isr');
  const { total, expiresAt, items } = verifiedVercelHome() && process.env.VERDICT_SUPABASE_RANKS === '1'
    ? await (await import('./public-verdict-ranks')).publicVerdictRanks(platform, page, size)
    : await readVerdictRanks(platform, page, size);
  const scope = { ...DEFAULT_SEARCH_GAMES_STATE, sort: 'highest-rated' as const };
  const byId = new Map<string, Game>();
  for (let i = 0; i < items.length; i += 20) {
    const batch = items.slice(i, i + 20);
    const cards = await readBrowseCards(batch.map(item => item.id), undefined, scope,
      new Map(batch.map(item => [item.id, item])));
    for (const card of cards) byId.set(card.id, card);
  }
  const games = items.map(({ id, slug, rank }) => {
    const game = byId.get(id);
    if (!game || game.slug !== slug || (platform && !game.platforms.some(p => p === platform)))
      throw new Error('Ranking identity changed');
    return { ...game, rank };
  });
  if (!(Date.now() < expiresAt) || !matchesChartPage(scope.sort, '', games,rankingProof(items))) throw new Error('Ranking changed');
  return { games, total };
}

async function readBrowseCards(ids: string[], projection?: 'newest' | 'trending' | 'upcoming', scope?: SearchGamesState,
  published?: Map<string, PublishedBrowseIdentity>): Promise<Game[]> {
  const hasRating = published && [...published.values()].some(item => item.publishedIgdb);
  const columns = GAME_CARD_COLUMNS_WITH_DESC + (projection === 'newest' || (scope && chartFor(scope.sort)) ? NEWEST_EVIDENCE_COLUMNS : hasRating ? ',igdb_id' : '') +
    (hasRating ? ',igdb_rating' : '') + (published?.size ? ',last_enriched_at' : '');
  const signal = AbortSignal.timeout(5000);
  let data: GameRow[];
  if (scope) {
    data = await hydrateBrowseCohort(createSearchQueryFactory(scope), ids, columns, signal);
  } else {
    const result = await measureBrowsePhase('browse_database', () =>
      getPublicSupabase().from('games').select(columns).in('id', ids).abortSignal(signal));
    if (result.error) throw result.error;
    data = (result.data ?? []) as unknown as GameRow[];
  }
  const rows = data.filter(row => isPublicSafeGame(row) && !hasUnavailableStatus(row))
    .map(row => {
      const proof = published?.get(row.id);
      return proof?.slug === row.slug
        ? applyPublishedSteamCover(applyPublishedIgdb(row, proof.publishedIgdb), proof.publishedCover) : row;
    });
  if (projection === 'upcoming') {
    const now = Date.now();
    return rankCatalogueCohort(rows, { query: '', sort: 'upcoming' }, false, now).map(row => projectBrowseCard(row, 'upcoming', now));
  }
  if (projection !== 'trending') return rows.map(row => mapGameRow(projection === 'newest' ? projectReviewedRelease(row) : row));
  const now = Date.now();
  return rows.flatMap(row => {
    const growth = getPlayerGrowthEvidence(row, now);
    return growth ? [{ ...mapGameRow(row), trendingReason: growth === 'fresh' ? 'Trending Up' : 'Past Momentum' }] : [];
  });
}

const pendingBrowseCards = new Map<string, Promise<Game[]>>();
function readSharedBrowseCards(ids: string[], projection?: 'newest' | 'trending' | 'upcoming', scope?: SearchGamesState,
  published?: Map<string, PublishedBrowseIdentity>): Promise<Game[]> {
  const key = JSON.stringify([ids, projection, scope, published ? [...published] : null]);
  const pending = pendingBrowseCards.get(key);
  if (pending) return pending;
  if (pendingBrowseCards.size >= 24 || key.length > 16384) return readBrowseCards(ids, projection, scope, published);
  const read = readBrowseCards(ids, projection, scope, published).finally(() => { pendingBrowseCards.delete(key); });
  pendingBrowseCards.set(key, read);
  return read;
}

const readCachedBrowseCards = compactPublicCache(readSharedBrowseCards.bind(null), ['public-browse-cards-v6', evidenceRevision], {
  revalidate: SEARCH_REVALIDATE_SECONDS, tags: ['public-search'],
});

async function readRankedBrowsePage(state: SearchGamesState, pool: RankedBrowsePool, scope?: SearchGamesState): Promise<PaginatedResponse<Game>> {
  const { page, sort } = state;
  if (sort === 'trending' && (pool.observedAt == null || Date.now() - pool.observedAt > 2 * SEARCH_REVALIDATE_SECONDS * 1000)) {
    throw new Error('Trending catalogue snapshot expired.');
  }
  const ids = pool.ids.slice((page - 1) * SEARCH_PAGE_SIZE, page * SEARCH_PAGE_SIZE);
  const projection = sort === 'newest' || sort === 'trending' ? sort : undefined;
  const read = !scope && page <= 3 && sort !== 'trending' ? readCachedBrowseCards : readSharedBrowseCards;
  // Hydration is a set lookup. Stable keys reuse the same public card read
  // when two rankings display the same games in different orders.
  const cards = ids.length ? await read([...ids].sort(), projection, scope) : [];
  const games = new Map(cards.map(game => [game.id, game]));
  if (cards.length !== ids.length) throw new Error('Browse page changed during hydration.');
  const totalIsExact = pool.totalIsExact;
  return {
    items: ids.flatMap(id => games.has(id) ? [games.get(id)!] : []),
    total: pool.ids.length, page, pageSize: SEARCH_PAGE_SIZE,
    hasMore: page * SEARCH_PAGE_SIZE < pool.ids.length, totalIsExact,
  };
}

// Home needs a single rail, never the full filtered discovery index.
// Keep the existing edge reader outside the verified Supabase deployment.
export async function readHomepageScoreChart() {
  const scope = { ...DEFAULT_SEARCH_GAMES_STATE, sort:'highest-rated' as const };
  if (process.env.VERDICT_SUPABASE_DISCOVERY !== '1' || process.env.VERDICT_SUPABASE_RANKS !== '1' ||
      !(await import('./homepage-isr')).verifiedVercelHome()) return readAuthoritativePreparedBrowse(scope);
  const items = await (await import('./public-verdict-ranks')).homeScorePrefix();
  const cards = await readSharedBrowseCards(items.map(item=>item.id).sort(),undefined,scope);
  const byId = new Map(cards.map(game=>[game.id,game]));
  if (cards.length!==items.length || items.some(item=>byId.get(item.id)?.slug!==item.slug))
    throw new Error('Home score chart identity changed');
  const ordered=items.map(item=>byId.get(item.id)!);
  if (!matchesChartPage(scope.sort,'',ordered,rankingProof(items)) || ordered.some(game=>!matchesChartFilters(game,scope)))
    throw new Error('Home score chart no longer matches its verified order');
  return {items:ordered};
}

export async function readAuthoritativePreparedBrowse(state: SearchGamesState): Promise<PaginatedResponse<Game> | null> {
  const independent = hasDiscoveryScope(state) && process.env.VERDICT_SUPABASE_DISCOVERY === '1' &&
    (await import('./homepage-isr')).verifiedVercelHome();
  const edge: Awaited<ReturnType<typeof readEdgePreparedBrowse>> = independent
    ? await (await import('./public-discovery')).publicDiscoveryPage(state)
    : await measureBrowsePhase('browse_edge', () => readEdgePreparedBrowse(state));
  // Log only a fixed stage and known SQL cancellation signal. Never include
  // query terms, identifiers, provider messages or the publication proof.
  function refused(stage: 'index'|'policy'|'expired'|'count'|'identity'|'reviews'|'ranking'|'hydrate'|'cancelled') {
    console.warn('[Search] prepared page unavailable', { stage, independent });
    return null;
  }
  if (!edge) return independent ? refused('index') : null;
  const { expiresAt, items, ...pagination } = edge;
  const ids = items.map(({ id }) => id).sort();
  try {
    const projection = state.sort === 'newest' || state.sort === 'upcoming' ? state.sort : undefined;
    const published = new Map(items.filter(item => item.publishedIgdb || item.publishedCover).map(item => [item.id, item]));
    const scope = { ...state, page: 1 };
    const cards = !ids.length ? [] : await measureBrowsePhase('browse_cards', () =>
      readSharedBrowseCards(ids, projection, scope, published.size ? published : undefined));
    const byId = new Map(cards.map(game => [game.id, game]));
    if (!independent && !usesEdgePreparedBrowse(state)) return refused('policy');
    if (Date.now() >= expiresAt) return refused('expired');
    if (cards.length !== ids.length) return refused('count');
    if (!items.every(({ id, slug }) => byId.get(id)?.slug === slug)) return refused('identity');
    if (state.minReviews && cards.some(game => game.reviewCount < Number(state.minReviews))) return refused('reviews');
    const ordered = items.map(({ id }) => byId.get(id)!);
    if (chartFor(state.sort) && (!matchesChartPage(state.sort, state.year, ordered,rankingProof(items)) ||
      ordered.some(game => !matchesChartFilters(game, state)))) return refused('ranking');
    // A complete first window also exhausts the visibility-filtered scope.
    // Later cursors never imply a global count.
    if (chartFor(state.sort) && state.page === 1 && !pagination.hasMore)
      return { ...pagination, items: ordered, total: ordered.length, totalIsExact: true };
    return { ...pagination, items: ordered };
  } catch (error) {
    // Preserve Next's dynamic-rendering signals and use the existing search on
    // provider timeouts or a changed public identity.
    unstable_rethrow(error);
    return refused(error && typeof error === 'object' && 'code' in error && error.code === '57014'
      ? 'cancelled' : 'hydrate');
  }
}

// The per-filter cache below is constructed per request. Coalesce misses
// at module scope, inside the loader, so every render still sees Next's
// lifecycle and a later request always rechecks the cache.
const shareFilteredRead = createRelatedReadCoalescer<PaginatedResponse<Game>>();

export async function loadSearchResults(state: SearchGamesState): Promise<PaginatedResponse<Game>> {
  // Recheck even cached and prepared pages before serializing their cards.
  const result = await readSearchResults(state);
  const items = result.items.filter(game => !withdrawnCatalogueFallback('/game/' + game.slug));
  return items.length === result.items.length ? result : { ...result, items, totalIsExact: false };
}

async function readSearchResults(state: SearchGamesState): Promise<PaginatedResponse<Game>> {
  if (hasDiscoveryScope(state)) {
    if (state.discoveryError || discoveryScopeError(state)) throw new Error('Unsupported Browse filters.');
    const results = await readAuthoritativePreparedBrowse(state);
    if (!results) throw new Error('Indexed Browse filters are temporarily unavailable.');
    return results;
  }
  if (state.sort==='relevance' && !state.query && !['Android','iOS'].includes(state.platform) &&
      process.env.VERDICT_SUPABASE_DISCOVERY==='1' && (await import('./homepage-isr')).verifiedVercelHome()) {
    try {
      const ids = await (await import('./public-discovery')).catalogueBrowseIds(state);
      return await readRankedBrowsePage(state,{ids,totalIsExact:true});
    } catch (error) {
      unstable_rethrow(error);
      if (state.page > 1) throw error;
      const fallback = await fetchSearchResults(state);
      return {...fallback,totalIsExact:false,notice:'Showing a limited selection while the catalogue reloads.'};
    }
  }
  const alias = expandGameSearchAlias(state.query);
  // ASCII ILIKE, slug and title matching are case-insensitive. Share the
  // same bounded cohort and cache entry across suggestion and Browse reads.
  const expandedQuery = state.sort === 'relevance' && /^[ -~]+$/.test(alias) ? alias.toLowerCase() : alias;
  if (expandedQuery !== state.query) state = { ...state, query: expandedQuery };
  if (state.sort === 'trending') return measureBrowsePhase('browse_activity', () => readPublicActivitySelection(state));
  if(state.sort==='upcoming'){
    const {loadUpcomingSearch}=await import('./upcoming-search');
    const scoped = state.query || state.platform !== 'All' || state.genre || state.year || state.monetization !== 'All';
    const current = await measureBrowsePhase('browse_upcoming', () =>
      loadUpcomingSearch(state, scoped ? readSharedBrowsePool(state) : readRankedBrowsePool('upcoming')));
    if (current.total || current.totalIsExact || !usesEdgePreparedBrowse(state)) return current;
    const saved = await readAuthoritativePreparedBrowse(state);
    return saved?.total ? { ...saved, totalIsExact: false, notice: 'Upcoming discovery is temporarily unavailable. Showing saved catalogue games.' } : current;
  }
  const edge = await readAuthoritativePreparedBrowse(state);
  if (edge) return edge;
  if (state.query && state.sort === 'relevance' && !['Android','iOS'].includes(state.platform) &&
      process.env.VERDICT_SUPABASE_DISCOVERY === '1' && (await import('./homepage-isr')).verifiedVercelHome())
    return searchTitlesAndStudios(state);
  return readBrowseSource(state);
}

// Keep the literal search, which also matches studios. Prefer the forgiving
// title matches only when they find more games.
async function searchTitlesAndStudios(state: SearchGamesState): Promise<PaginatedResponse<Game>> {
  let ids: string[] = [];
  try {
    const discovery = await import('./public-discovery');
    ids = await discovery.catalogueTitleIds(state.query, state);
    // The saved index answers title searches without scanning the games table.
    // Only a studio name still needs the database.
    if (ids.length && !await discovery.namesStudio(state.query))
      return await readRankedBrowsePage(state, { ids, totalIsExact: true });
  } catch (error) {
    unstable_rethrow(error);
    console.warn('[Search] title index unavailable');
  }
  const literal = await readBrowseSource(state).catch(error => {
    unstable_rethrow(error);
    if (!ids.length) throw error;
    return null;
  });
  const found = literal?.items.some(game => game.isPreview) ? 0 : literal?.total ?? 0;
  return ids.length > found ? readRankedBrowsePage(state, { ids, totalIsExact: true }) : literal!;
}

export const SUGGESTION_LIMIT = 6;
/** Six cards for the search box. Reads only the games it shows. */
export async function loadSearchSuggestions(query: string): Promise<Game[]> {
  const alias = expandGameSearchAlias(query).toLowerCase();
  const state: SearchGamesState = { ...DEFAULT_SEARCH_GAMES_STATE, query: alias };
  let ids: string[] = [];
  if (process.env.VERDICT_SUPABASE_DISCOVERY === '1' && (await import('./homepage-isr')).verifiedVercelHome()) {
    try {
      ids = (await (await import('./public-discovery')).catalogueTitleIds(alias, state)).slice(0, SUGGESTION_LIMIT);
    } catch (error) {
      unstable_rethrow(error);
      console.warn('[Search] suggestion index unavailable');
    }
  }
  if (!ids.length) return (await loadSearchResults(state)).items.filter(game => !game.isPreview).slice(0, SUGGESTION_LIMIT);
  const byId = new Map((await readSharedBrowseCards([...ids].sort())).map(game => [game.id, game]));
  return ids.flatMap(id => byId.get(id) ?? []).filter(game => !withdrawnCatalogueFallback('/game/' + game.slug));
}

async function readBrowseSource(state: SearchGamesState): Promise<PaginatedResponse<Game>> {
  // Next bypasses nested unstable_cache reads. Keep the cohort and small-card
  // caches outside the per-filter response cache, or every page rescans1,000 rows.
  return measureBrowsePhase('browse_source', async () => {
    if(!state.query && state.platform==='All' && !state.genre && !state.year && state.monetization==='All')return fetchSearchResults(state);
    if (['newest', 'recently-added'].includes(state.sort) || (state.sort === 'top-rated' && !state.query)) {
      const scope = { ...state, page: 1 };
      return readRankedBrowsePage(state, await readScopedBrowsePool(scope, browseFreshnessWindow(state.sort)), scope);
    }
    const cacheKey = JSON.stringify(searchGamesStateToFilters(state));
    return compactPublicCache(
      (() => shareFilteredRead(cacheKey, () => fetchSearchResults(state))).bind(null),
      [SEARCH_RESULTS_CACHE_NAMESPACE, evidenceRevision, cacheKey],
      { revalidate: SEARCH_REVALIDATE_SECONDS }
    )();
  });
}

export async function readPublicActivitySelection(state: SearchGamesState, legacyGrowth = false): Promise<PaginatedResponse<Game>> {
  if (!hasPublicSupabaseEnv()) return createEmptySearchResult(state.page);
  const { readSharedActivityCandidates } = await import('./homepage');
  const rows = await readSharedActivityCandidates();
  const mode = ACTIVITY_MODES.find(entry => entry.key === (state.activity ?? 'rising'))!;
  const now = Date.now();
  const { picks } = selectPublicPopularity(rows, rows.length, now, { activity: legacyGrowth ? undefined : mode.label });
  const rising = !legacyGrowth && mode.key === 'rising';
  const staleObservations = (state.activity === 'past' || (state.activity ?? 'rising') === 'rising') &&
    rows.some(row => Boolean(row.players_updated_at)) &&
    !rows.some(row => Date.parse(row.players_updated_at ?? '') >= now - 7 * 86_400_000);
  let candidates = legacyGrowth ? picks.filter(({ reason }) => reason === 'Trending Up' || reason === 'Past Momentum') : picks;
  // Use the same saved observations. Never mix stale growth into the fresh ranking.
  if (rising) {
    const ids = new Set(picks.map(({row}) => row.id));
    const played = selectPublicPopularity(rows, rows.length, now, {activity:'Popular Now'}).picks;
    candidates = picks.concat(played.filter(({row}) => !ids.has(row.id)));
  }
  if (candidates.length && (state.query || state.platform !== 'All' || state.genre || state.year || state.monetization !== 'All')) {
    const signal = AbortSignal.timeout(4500);
    const filter = createSearchQueryFactory(state, true);
    const matching = await hydrateBrowseCohort(filter, candidates.map(({ row }) => row.id), 'id', signal);
    const admitted = new Set(matching.map(({ id }) => id));
    candidates = candidates.filter(({ row }) => admitted.has(row.id));
  }
  const offset = (state.page - 1) * SEARCH_PAGE_SIZE;
  const increases = rising ? candidates.filter(p => p.reason === 'Trending Up').length : 0;
  const showMostPlayed = rising && increases === 0;
  if (rising && increases) candidates = candidates.slice(0, Math.max(increases, SEARCH_PAGE_SIZE));
  const page = candidates.slice(offset, offset + SEARCH_PAGE_SIZE);
  const permitted = page.length ? await readBrowseCards(page.map(({ row }) => row.id)) : [];
  const cards = new Map(permitted.map(game => [game.id, game]));
  if (page.some(({ row }) => cards.get(row.id)?.slug !== row.slug)) throw new Error('Activity catalogue changed during the read');
  return {
    total: candidates.length, totalIsExact: false, page: state.page, pageSize: SEARCH_PAGE_SIZE,
    hasMore: offset + SEARCH_PAGE_SIZE < candidates.length,
    items: page.map(({ row, reason }) => ({
      ...cards.get(row.id)!,
      ...(reason === 'Trending Up' || reason === 'Popular Now' || reason === 'Past Momentum' ? {
        currentPlayers: row.current_players ?? 0, playersUpdatedAt: row.players_updated_at ?? undefined,
        momentum: row.momentum ?? 0,
      } : {}),
      trendingReason: reason,
    })),
    ...(rising && increases && candidates.length > increases ? {
      notice: `${increases} verified increases first, followed by ${candidates.length-increases} other most-played games from the last 24 hours.`
    } : showMostPlayed && candidates.length ? { notice: 'No verified increases qualify for Trending Up. Showing Most Played from the past 24 hours.' } : staleObservations ? { notice: 'Saved Steam observations are older than seven days. Current growth cannot be assessed from this selection.' } : {}),
  };
}
