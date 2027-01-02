import { visibleCatalogueGame } from '@/lib/catalogue-withdrawal-fallback';
import { hasDisputedSteamEdition } from '../utils/steam-identity.mjs';
import { compactPublicCache } from './compact-public-cache';
import { projectExploreRow, catalogueGenreDefinition } from './explore-projection';
import { removedFreeOffer } from '../utils/reviewed-game-metadata.mjs';
import { movedReleases, reconcileStoreRelease } from '../utils/store-release-history.mjs';
import { getPublicSupabase } from '@/lib/supabase/public';
import { isPublicSafeGame, isPublicSafeRawgGame } from '@/lib/utils/publicSafety';
import { readPublishedOnly, readCalendarUpcomingSnapshot } from '@/lib/services/upcoming-snapshot';
import { selectCatalogueArtwork } from '@/lib/utils/artwork';
import { matchReviewedCatalogueRelease } from './reviewed-catalogue-releases';
import { reviewedUpcomingArtwork } from '@/lib/utils/reviewed-upcoming-artwork';
import { defaultExploreSort, EXPLORE_GENRES } from '@/lib/utils/explore-filters';
import { normalizeTitle } from '@/lib/utils/slugify';
import { boundedHomepageRead, renderingCachedHome, homepageSignal, currentHomepageSignal } from '@/lib/services/homepage-budget';
import { isPrimaryDiscoveryGame } from '@/lib/utils/discovery';
import { dedupePublicCanonicalRows } from '@/lib/utils/publicCanonical';
import { confidenceWeightedScore } from '@/lib/utils/quality';
import { hasEarlyAccessSignal, hasKnownFullRelease, hasUnavailableStatus, hasUnreleasedStatus, isAnticipatedCatalogueRelease } from '@/lib/utils/release-status';
import { getReviewedReleaseTiming, readReleaseTimings } from '@/lib/services/release-timing';
import { getReviewedStoreLaunch } from '@/lib/utils/reviewed-release-timing';
import { compareUpcomingTiming, formatReleaseTiming, releaseTimingMonth, resolveReleaseTiming } from '@/lib/utils/release-timing';
import { readCataloguePage } from '@/lib/services/explore-query';
import { loadProviderRanking } from '@/lib/services/provider-explore';
import { mapGameRowAt } from '@/lib/db/mappers';
import { matchReviewedNintendoPreview, metroidRavenousRelease } from '@/lib/utils/reviewed-nintendo-release.mjs';
import { previewEdgeGX } from '@/lib/services/preview-edge-gx';
import type { GameRow } from '@/lib/supabase/types';
import type { Game } from '@/lib/types';
import type { RawgListResponse, RawgListType, RawgListGameItem, ExploreSort } from '@/lib/api';

const columns = 'id,is_featured_manual,is_adult,rawg_id,slug,title,release_date,release_status,cover_image,header_image,steam_app_id,score,verdict_score,confidence,review_count,current_players,platforms,genres,tags,description,franchise,developer,publisher,created_at';

const readUpcomingMatches = compactPublicCache(async (ids:number[], includeReviewedNintendo: boolean) => {
  if (!ids.length) return [];
  const query = getPublicSupabase().from('games')
    .select('id,rawg_id,igdb_id,slug,title,is_adult,description,cover_image,header_image,steam_app_id,is_featured_manual,tags,genres,platforms,release_status,release_date,monetization');
  const reviewed = metroidRavenousRelease;
  const matched = includeReviewedNintendo
    ? query.or(`rawg_id.in.(${ids.join(',')}),and(slug.eq.${reviewed.slug},igdb_id.eq.${reviewed.igdbId})`)
    : query.in('rawg_id',ids);
  const {data,error} = await matched.abortSignal(homepageSignal(AbortSignal.timeout(renderingCachedHome() ? 4500 : 1800)));
  if (error) throw error;
  // Keep excluded identities so the provider item cannot reappear as
  // an unmatched preview. Evaluate the full text once before caching.
  return (data || []).map(input => {
    const row = reconcileStoreRelease(input);
    const eligible = isPublicSafeGame(row) && !hasUnavailableStatus(row)
      && !hasKnownFullRelease(row) && !matchReviewedCatalogueRelease(row) && isPrimaryDiscoveryGame(row);
    return { ...row, description: undefined, eligible };
  });
}, ['upcoming-public-matches-v5'], {revalidate:300,tags:['public-explore']});
// A failure throws so Next retains its last good snapshot on revalidation.

// Small independently cached chunks stay below Next's 2MB cache-entry limit.
// Descriptions are used for safety/edition checks, then excluded from the cache.
const fetchCatalogueChunk = async (type: RawgListType, year: number, genre: string, day: string, offset: number) => {
  const since = new Date(`${day}T00:00:00Z`); since.setUTCDate(since.getUTCDate() - 83);
    let query = getPublicSupabase().from('games').select(columns);
    if (type === 'recent' && process.env.VERCEL_ENV) {
      const { checkedExclusions } = await import('./public-verdict-ranks');
      const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
      query = query.not('id', 'in', '(' + denied.join(',') + ')');
    }
    if (type === 'best-of-year') query = query.or(`release_date.gt.${day},release_status.in.(announced,coming_soon,upcoming,unreleased,tba,early_access)`);
    else query = query.lte('release_date', day);
    const first = type === 'popular-in-year' ? `${year}-01-01` : type === 'recent' ? since.toISOString().slice(0,10) : '';
    const last = type === 'popular-in-year' ? `${year}-12-31` : day;
    if (first) {
      const extra = movedReleases.filter(r => r.full && r.full >= first && r.full <= last).map(r => r.id);
      query = extra.length ? query.or(`and(release_date.gte.${first},release_date.lte.${last}),id.in.(${extra.join(',')})`)
        : query.gte('release_date',first).lte('release_date',last);
    }
    if (type === 'genre') query = query.contains('genres', [EXPLORE_GENRES[genre]]);
    if (type === 'all-time' || type === 'popular-in-year') query = query.gte('review_count', 100);
    const { data, error } = await query.order('id').range(offset, offset + 249).abortSignal(AbortSignal.timeout(5000));
    if (error) throw error;
    const rows = (data || []) as unknown as GameRow[];
    return { complete: rows.length < 250, rows: rows.map(reconcileStoreRelease).filter((row: GameRow) =>
      (!first || !!row.release_date && row.release_date >= first && row.release_date <= last) && isPublicSafeGame(row) && isPrimaryDiscoveryGame(row)
      && (type !== 'best-of-year' || isAnticipatedCatalogueRelease(row, day))
      && !['cancelled', 'canceled', 'delisted'].includes(row.release_status || '')
      && (!['all-time','popular-in-year','recent'].includes(type) || !hasEarlyAccessSignal(row) && !hasUnreleasedStatus(row)))
      .map((row: GameRow) => ({ ...row, description: '' })), fetchedAt: new Date().toISOString() };
};
const readRecentChunk = compactPublicCache(fetchCatalogueChunk, ['explore-recent-v3'], { revalidate: 21600, tags: ['public-explore'] });
const readCatalogueChunk = compactPublicCache(fetchCatalogueChunk, ['explore-catalogue-chunk-v6'], { revalidate: 21600 });

async function readCataloguePool(type: RawgListType, year: number, genre: string, day: string, deadline:number) {
  const rows: GameRow[] = [];
  let fetchedAt = new Date().toISOString();
  const recent = type === 'recent';
  for (let offset = 0; offset < 20000; offset += recent ? 250 : 500) {
    // Stop this caller between chunks. An in-flight cache read can still
    // satisfy another subscriber and has its own transport timeout.
    if(Date.now()>=deadline)throw new DOMException('Explore deadline','TimeoutError');
    const chunks = recent ? [await readRecentChunk(type,year,genre,day,offset)]
      : await Promise.all([offset,offset + 250].map(start => readCatalogueChunk(type,year,genre,day,start)));
    for (const chunk of chunks) {
      rows.push(...chunk.rows);
      if (chunk.fetchedAt < fetchedAt) fetchedAt = chunk.fetchedAt;
      if (chunk.complete) return { rows: dedupePublicCanonicalRows(rows), fetchedAt };
    }
  }
  throw new Error('Explore pool exceeds supported read budget');
}

const definitions: Record<RawgListType, string> = {
  'best-of-year': 'Saved upcoming games. Release dates may change.',
  'popular-in-year': 'Released games from the selected year with at least 100 reviews. Verdict ranking balances scores with review confidence; popularity uses review volume. Alphabetical and date options use the selected order.',
  'all-time': 'VerdictGames Top 250: released primary games with at least 100 reviews, ordered by confidence-weighted Verdict ranking. Editions are deduplicated.',
  recent: 'Catalogue releases from the last 12 weeks ranked by review volume, including today. Calendar also lists scheduled dates and later platform launches. Added to catalogue uses the date the record was added.',
  genre: catalogueGenreDefinition,
};

export function sortExploreItems(items: RawgListGameItem[], sort: ExploreSort, type: RawgListType) {
  const selected = sort === 'default' ? type === 'recent' ? 'popular' : type === 'best-of-year' || type === 'genre' ? 'popular' : 'rating' : sort;
  return [...items].sort((a, b) => {
    let result = 0;
    if (selected === 'name-asc') result = a.name.localeCompare(b.name);
    if (selected === 'name-desc') result = b.name.localeCompare(a.name);
    if (selected === 'rating') result = (b.rankingScore || 0) - (a.rankingScore || 0);
    if (selected === 'popular') result = (b.metricSource === 'rawg' ? b.added : b.ratingsCount) - (a.metricSource === 'rawg' ? a.added : a.ratingsCount);
    if (selected === 'newest') result = (b.released || '').localeCompare(a.released || '');
    if (selected === 'oldest') result = (a.released || '9999').localeCompare(b.released || '9999');
    if (selected === 'added') result = (b.catalogueAdded || '').localeCompare(a.catalogueAdded || '');
    return result || (selected === 'popular' && type === 'recent' ? (b.released || '').localeCompare(a.released || '') : 0) || a.slug.localeCompare(b.slug);
  });
}

export type ExplorePhase = 'snapshot' | 'matches' | 'catalogue_query' | 'legacy_pool';
// A broad secondary Adventure tag does not make a role-playing campaign an adventure title.
export function genrePlacement(genre:string, genres:readonly string[] | null, tags:readonly string[] | null) {
  // Broad RPG tags also occur on action games and MOBAs. The genre chart
  // requires a catalogue genre match even when using Browse on timeout.
  if(genre==='role-playing-games-rpg') return !!genres?.includes('RPG');
  if(genre!=='adventure') return true;
  return ![...(genres??[]),...(tags??[])].some(value=>/^(?:CRPG|Computer RPG|Turn[- ]based RPG|Tactical RPG|Party[- ]based RPG|Role-playing game)$/i.test(value))
    && !(genres?.includes('RPG') && (genres.includes('Strategy') || genres.indexOf('RPG') < genres.indexOf('Adventure')));
}

const previousPages = new Map<string, {at:number; value:RawgListResponse}>();
export async function loadExplore(type: RawgListType, page = 1, pageSize = 24, year = new Date().getUTCFullYear() - 1, genre = 'action', sort: ExploreSort = defaultExploreSort(type), platform = '', onTiming?: (phase: ExplorePhase, milliseconds: number) => void, options?: { snapshotOnly?: boolean; publishedOnly?: boolean; releaseMonth?: string; calendar?: boolean; dateBrowse?: boolean }): Promise<RawgListResponse> {
  const read = () => queryExplore(type,page,pageSize,year,genre,sort,platform,onTiming,options);
  if (options || renderingCachedHome() || process.env.VERCEL_ENV !== 'production') return read();
  const key = JSON.stringify([type,page,pageSize,year,genre,sort,platform,new Date().toISOString().slice(0,10)]);
  try {
    // The transport owns its abort signal. A late subscriber keeps its own budget.
    const pending=queryExplore(type,page,pageSize,year,genre,sort,platform,onTiming,options,Date.now()+3700);
    const value = await boundedHomepageRead(3700, () => pending);
    if (!value.degraded && value.items.length) {
      if (previousPages.size >= 24) previousPages.delete(previousPages.keys().next().value!);
      previousPages.set(key,{at:Date.now(),value});
    }
    return value;
  } catch(error) {
    const last = previousPages.get(key);
    if (!last || Date.now()-last.at > 900_000) throw error;
    return {...last.value,degraded:true,notice:'Showing the last saved results for these filters.'};
  }
}

const offeredPlatforms = (lists: readonly string[][]) =>
  [...new Set(lists.flat().map(name => name === 'Xbox Series S/X' ? 'Xbox Series X|S' : name))].sort();

async function queryExplore(type: RawgListType, page = 1, pageSize = 24, year = new Date().getUTCFullYear() - 1, genre = 'action', sort: ExploreSort = defaultExploreSort(type), platform = '', onTiming?: (phase: ExplorePhase, milliseconds: number) => void, options?: { snapshotOnly?: boolean; publishedOnly?: boolean; releaseMonth?: string; calendar?: boolean; dateBrowse?: boolean },deadline=Infinity): Promise<RawgListResponse> {
  const communityDefault = (type === 'all-time' || type === 'popular-in-year') && sort === 'default';
  if (!options?.snapshotOnly && !options?.calendar &&
      process.env.VERCEL_ENV === "preview" && process.env.VERDICT_PREVIEW_EDGE_GX === "1") {
    const params = new URLSearchParams({ type, page: String(page), pageSize: String(pageSize),
      year: String(year), genre, sort, platform });
    const response = await previewEdgeGX(new Request(`https://preview.invalid/api/rawg/lists?${params}`), process.env);
    if (response?.ok) {
      const payload = await response.json();
      const result = payload?.data;
      if (payload?.success === true && result?.page === page && result.pageSize === pageSize &&
          Array.isArray(result.items) && result.items.length <= pageSize &&
          (result.source === 'rawg' || !communityDefault && result.source === 'catalogue')) return result;
    }
    throw new Error('Preview catalogue feed is temporarily unavailable');
  }
  // Measure outside cache callbacks so diagnostics never multiply cache keys.
  async function measure<T>(phase: ExplorePhase, operation: () => PromiseLike<T>): Promise<T> {
    const start = performance.now();
    try { return await operation(); } finally { onTiming?.(phase, performance.now() - start); }
  }
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  // The RAWG reader already handles verified last-good data. Never substitute
  // a different ranking when that source and its backup are unavailable.
  if (communityDefault) return measure('snapshot', () => loadProviderRanking(type,year,page,pageSize,platform,today));
  if (type === 'all-time' && process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1') {
    const { readRankedCards } = await import('./search');
    const { games, total } = await readRankedCards(platform, page, pageSize);
    return {
      source: 'catalogue', count: total, page, pageSize, hasNext: page * pageSize < total,
      degraded: false,
      definition: process.env.VERDICT_SUPABASE_DISCOVERY === '1' && process.env.VERDICT_SUPABASE_RANKS === '1'
        ? 'Confidence-weighted Top 250. Steam and other games are compared by percentile within their group. More evidence gives a score more weight. Platform filters retain global positions.'
        : 'Released primary games with at least 100 reviews and a non-provisional Verdict Score. Ordered by score, then review volume and stable game ID. Shared review pools appear once. Platform filters retain global positions.',
      items: games.map(game => ({
        catalogueId: game.id, rawgId: game.rawgId ?? 0, slug: game.slug, name: game.title, rank: game.rank,
        ...selectCatalogueArtwork({ cover_image: game.coverImage, header_image: game.headerImage, steam_app_id: game.steamAppId }),
        tags: game.tags ?? [], released: game.releaseDate, tba: false, earlyAccess: false,
        metricSource: 'catalogue', verdictScore: game.verdictScore, rating: 0, ratingsCount: game.reviewCount,
        metacritic: null, added: 0, toplay: 0, playing: 0, owned: 0, platforms: game.platforms,
        genres: game.genres, screenshots: [], clip: null,
      })),
    };
  }
  let items: RawgListGameItem[] | undefined;
  const source = 'catalogue' as const;
  let fetchedAt = new Date().toISOString();
  if (type === 'best-of-year') {
    try {
      const response = await measure('snapshot', options?.calendar && !options.publishedOnly ? readCalendarUpcomingSnapshot : readPublishedOnly);
      const seen = new Set<number>();
      const matching = response.results.filter(item => {
        // RAWG's exclude_additions feed can still contain a known expansion.
        // Steam identifies this exact edition as DLC for Cronos: The New Dawn.
        // https://store.steampowered.com/app/4768180/
        if (item.id === 1018110 && item.slug === 'cronos-lazarus') return false;
        // Expansion, per https://forza.net/news/forza-horizon-6-racers-paradise
        if (item.id === 1021186 && item.slug === 'forza-horizon-6-racers-paradise') return false;
        const reviewed = getReviewedReleaseTiming(item.id, item.released);
        if (options?.calendar && options.releaseMonth &&
            releaseTimingMonth(reviewed ?? resolveReleaseTiming(item.released, { tba: item.tba })) !== options.releaseMonth) return false;
        const reviewedFuture = reviewed?.precision === 'day' && reviewed.value > today ||
          reviewed?.precision === 'month' && reviewed.value > today.slice(0, 7);
        const calendarDate = options?.calendar && options.releaseMonth && !item.tba && item.released?.slice(0, 7) === options.releaseMonth;
        return isPublicSafeRawgGame(item) && (item.tba || !item.released || item.released > today ||
          reviewedFuture || calendarDate || sort === 'with-early-access' && hasEarlyAccessSignal({ tags: (item.tags || []).map(tag => tag.name) })) && !seen.has(item.id) && Boolean(seen.add(item.id));
      });
      // Batch identity lookups without discarding later candidates before
      // eligibility, edition reconciliation, sorting and pagination.
      const upcoming = matching;
      let matchesUnavailable = false;
      const ids = upcoming.map(item => item.id).filter(id => Number.isSafeInteger(id) && id > 0);
      const includeReviewedNintendo = upcoming.some(matchReviewedNintendoPreview);
      const reviewed = metroidRavenousRelease;
      // Absence from a successful lookup can mean a preview. A failed
      // lookup must never turn an excluded catalogue row into a preview.
      const verified = new Set<number>();
      const matches: Awaited<ReturnType<typeof readUpcomingMatches>> = [];
      const readBatch = async (offset: number) => {
        const batch = ids.slice(offset, offset + 100);
        const rows = await readUpcomingMatches(batch,
          includeReviewedNintendo && batch.includes(reviewed.previewRawgId));
        currentHomepageSignal()?.throwIfAborted();
        matches.push(...rows);
        for (const id of batch) verified.add(id);
      };
      const offsets = Array.from({length:Math.ceil(ids.length/100)}, (_,i) => i*100);
      await measure('matches', async () => {
        if (options?.calendar) {
          await boundedHomepageRead(900, async () => {
            for (const offset of offsets) {
              currentHomepageSignal()?.throwIfAborted();
              await readBatch(offset);
            }
          }).catch(() => {matchesUnavailable=true;});
        } else {
          const results = await Promise.allSettled(offsets.map(readBatch));
          matchesUnavailable = results.some(result => result.status === 'rejected');
        }
      });
      if (matchesUnavailable && !verified.size) throw new Error('Upcoming identity checks unavailable');
      const byId = new Map((matches || []).map(item => [item.rawg_id, item]));
      const nintendoCatalogue = includeReviewedNintendo ? matches.find(row =>
        row.igdb_id === reviewed.igdbId && row.slug === reviewed.slug && row.title === reviewed.title &&
        row.release_status === 'upcoming' && row.release_date === reviewed.releaseDate &&
        row.platforms?.length === 1 && row.platforms[0] === reviewed.platform &&
        row.rawg_id == null && row.steam_app_id == null &&
        row.eligible) : undefined;
      if (nintendoCatalogue) byId.set(reviewed.previewRawgId, nintendoCatalogue);
      const eligibleUpcoming = upcoming.filter(item => {
        if(!verified.has(item.id))return false;
        const local = byId.get(item.id);
        return !local || local.eligible
          && (options?.calendar || !local.release_date || local.release_date > today
            || isAnticipatedCatalogueRelease(local, today));
      });
      const upcomingPlatforms = (item: typeof eligibleUpcoming[number]) => {
        const reviewed = matchReviewedNintendoPreview(item);
        return reviewed ? [reviewed.platform] : (item.platforms ?? []).map(p => p.platform.name);
      };
      const safeUpcoming = eligibleUpcoming.filter(item => isPrimaryDiscoveryGame({title:item.name,description:''})
        && visibleCatalogueGame({slug:byId.get(item.id)?.slug || item.slug})
        && /^[a-z0-9-]{1,100}$/i.test(byId.get(item.id)?.slug || item.slug));
      const identity = (item: typeof safeUpcoming[number]) => ({ id: byId.get(item.id)?.id, title: item.name, igdbId: byId.get(item.id)?.igdb_id });
      const evidence = !options?.calendar ? () => undefined : await readReleaseTimings(safeUpcoming.map(identity), options?.calendar, () => { if (options?.calendar) matchesUnavailable = true; });
      const releaseTimings = new Map(safeUpcoming.map(item => {
        const confirmed = getReviewedReleaseTiming(item.id, item.released, evidence(identity(item), item.released));
        const recentCalendarDate = options?.calendar && item.released && item.released <= today;
        // An expired provider date might be a postponement. Require an independent date before showing it.
        const timing = resolveReleaseTiming(item.released, { upcoming: true,
          tba: item.tba || Boolean(recentCalendarDate && !confirmed), evidence: confirmed });
        return [item.id, timing] as const;
      }));
      const count = (n: number | undefined) => n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : 0;
      const wants = (item: typeof safeUpcoming[number]) => count(item.added_by_status?.toplay);
      const demand = (item:typeof safeUpcoming[number]) => {
        const signal=item.anticipation;
        return Math.log1p(count(item.added)) + 2*Math.log1p(count(signal?.interest)) + 3*Math.log1p(count(signal?.gain));
      };
      // Legacy art snapshots have no provider timestamps. Once the daily
      // enrichment publishes them, require recent evidence on every ranked item.
      const datedFeed = response.results.some(item => Number.isFinite(item.anticipation?.updated));
      const ordered = safeUpcoming
        .filter(item => {
          // The developer announced a hold. A database edit is not a resumption.
          // https://gameinformer.com/2019/12/03/campo-santos-in-the-valley-of-the-gods-officially-on-hold
          if(item.slug==='in-the-valley-of-gods' || item.anticipation?.igdb===76883) return false;
          if (/cancelled|canceled|on[ _-]?hold/i.test(item.anticipation?.status || '')) return false;
          if (options?.calendar) return true;
          if (!options?.dateBrowse && datedFeed) {
            const updated = item.anticipation?.updated;
            if (!updated || !Number.isFinite(updated) || updated*1000 < Date.parse(today)-3*365.25*86400000
              || updated*1000 >= Date.parse(today)+86400000) return false;
          }
          if (sort !== 'confirmed' && !options?.dateBrowse && count(item.added) < 2) return false;
          if (sort === 'with-early-access') return true;
          const local = byId.get(item.id);
          const timing = releaseTimings.get(item.id)!;
          if (local && hasEarlyAccessSignal(local) || hasEarlyAccessSignal({ tags: (item.tags || []).map(tag => tag.name) })
            || getReviewedStoreLaunch(item.id, item.released, local?.steam_app_id)?.earlyAccess
            || item.released && item.released <= today && !item.tba) return false;
          return sort !== 'confirmed' || timing.precision === 'day' && timing.value > today && !timing.value.endsWith('-12-31');
        })
        .filter(item => !options?.releaseMonth || releaseTimingMonth(releaseTimings.get(item.id)!) === options.releaseMonth)
        // Pick the same representative for a shared identity in every sort.
        .sort((a, b) => demand(b) - demand(a) || a.slug.localeCompare(b.slug) || a.id - b.id);
      const identities = new Set<string>();
      const listed = ordered.filter(item => {
        const local = byId.get(item.id);
        const keys = [`slug:${local?.slug || item.slug}`, `title:${normalizeTitle(local?.title || item.name)}`];
        const reviewed = reviewedUpcomingArtwork(item.id,item.name);
        if (reviewed) keys.push('official:'+reviewed.source);
        if (local?.steam_app_id) keys.push(`steam:${local.steam_app_id}`);
        if (keys.some(key => identities.has(key))) return false;
        for (const key of keys) identities.add(key);
        return true;
      });
      // Filter last, so the menu can offer exactly the platforms this list has.
      const representatives = listed.filter(item => !platform || upcomingPlatforms(item).some(name =>
        name === platform || platform === 'Xbox Series X|S' && name === 'Xbox Series S/X'));
      // Keep one edition per identity before ordering. Missing counts do not
      // represent zero demand and cannot earn a position on this chart.
      const distinct = sort === 'want-to-play'
        ? representatives.filter(item => wants(item) > 0).sort((a, b) => wants(b) - wants(a))
        : representatives;
      if (sort !== 'default' && sort !== 'popular' && sort !== 'want-to-play' && sort !== 'confirmed' && sort !== 'with-early-access') distinct.sort((a, b) => {
        const result = sort === 'name-asc' ? a.name.localeCompare(b.name)
          : sort === 'name-desc' ? b.name.localeCompare(a.name)
          : compareUpcomingTiming(releaseTimings.get(a.id)!, releaseTimings.get(b.id)!, sort === 'newest');
        return result || a.slug.localeCompare(b.slug) || a.id - b.id;
      });
      const visible = distinct.slice((page-1)*pageSize,page*pageSize);
      const mapped:RawgListGameItem[] = visible.map(item => {
        const local=byId.get(item.id);
        const releaseTiming = releaseTimings.get(item.id)!;
        const storefront = getReviewedStoreLaunch(item.id, item.released, local?.steam_app_id);
        const earlyAccessLaunch = storefront?.earlyAccess === true && (Boolean(options?.calendar) || storefront.date > today);
        const reviewed = reviewedUpcomingArtwork(item.id, item.name);
        const artwork = selectCatalogueArtwork(local, item.background_image);
        if (reviewed?.landscape && (!local?.header_image || !local.is_featured_manual &&
          (local.header_image === local.cover_image || local.header_image === item.background_image))) {
          artwork.landscapeImage = reviewed.landscape;
          artwork.landscapeImageKind = 'artwork';
          if (artwork.imageKind !== 'cover') {
            artwork.image = reviewed.portrait ?? reviewed.landscape;
            artwork.imageKind = reviewed.portrait ? 'cover' : 'artwork';
          }
        }
        if (reviewed?.portrait && artwork.imageKind !== 'cover' && !local?.is_featured_manual) {
          artwork.image = reviewed.portrait;
          artwork.imageKind = 'cover';
        }
        const alternateCover = item.savedCover ? item.savedSteam ?? (artwork.imageKind === 'cover' ? artwork.image ?? undefined : undefined) : undefined;
        if (item.savedCover || (item.savedSteam && artwork.imageKind !== 'cover')) {
          artwork.image = item.savedCover ?? item.savedSteam!;
          artwork.imageKind = 'cover';
        }
        return {alternateCover,rawgId:item.id,slug:local?.slug || (item.slug==='grand-theft-aito-vi'?'grand-theft-auto-vi':item.slug),name:item.name,
          catalogueId:local?.id,tags:(item.tags||[]).map(tag=>tag.name),
          monetization:hasDisputedSteamEdition(local?.slug, local?.steam_app_id)
            || (local && removedFreeOffer(local.id, local.slug, local.steam_app_id, local.monetization))
            ? 'Unknown' : local?.monetization as Game['monetization'] | undefined,
          released:storefront?.date ?? item.released,tba:releaseTiming.precision === 'tba',...artwork,
          rating:item.rating,ratingsCount:item.ratings_count,metacritic:item.metacritic,metricSource:'rawg',
          earlyAccessLaunch,
          earlyAccess:!earlyAccessLaunch && (hasEarlyAccessSignal(local ?? { tags: (item.tags || []).map(tag => tag.name) }) ||
            Boolean(!storefront && item.released && item.released < today && releaseTiming.precision === 'day' &&
              getReviewedReleaseTiming(item.id, item.released)?.precision === 'day')),
          releaseTiming,releaseWindow:releaseTiming.precision === 'day' || releaseTiming.precision === 'tba' ? undefined : formatReleaseTiming(releaseTiming),
          added:count(item.added),
          toplay:wants(item),playing:count(item.added_by_status?.playing),owned:count(item.added_by_status?.owned),
          platforms:upcomingPlatforms(item),
          genres:item.genres?.length ? item.genres.map(g=>g.name) : local?.genres?.length ? local.genres : reviewed?.genres ?? [],
          screenshots:[],clip:null};
      });
      // Measure availability over the same platform and identity cohort before pagination.
      const interestMetrics = {
        additions: representatives.some(item => count(item.added) > 0),
        wantToPlay: representatives.some(item => wants(item) > 0),
        distinct: representatives.some(item => wants(item) !== count(item.added)),
      };
      const fresh = response.complete && Date.now()-Date.parse(response.fetchedAt)<=43200_000;
      return {interestMetrics,platforms:offeredPlatforms(listed.map(upcomingPlatforms)),items:mapped,count:distinct.length,page,pageSize,hasNext:page*pageSize<distinct.length,source:'rawg',
        fetchedAt:response.fetchedAt,degraded:matchesUnavailable || !fresh,
        ...(matchesUnavailable ? {verifiedSubset:fresh,notice:'Some catalogue details are temporarily unavailable. Showing only checked games.'} : {}),
        definition:sort === 'want-to-play'
          ? 'Games in the upcoming RAWG selection with a positive want-to-play count. Higher counts rank first, then more library additions.'
          : sort === 'confirmed' ? 'Upcoming releases with a calendar day, ranked by verified interest, recent activity and library additions.'
          : sort === 'with-early-access' ? 'Upcoming games including Early Access, ranked by verified interest, recent activity and library additions.'
          : options?.dateBrowse || options?.calendar ? 'Upcoming games by release date.'
          : 'Ranked by verified interest, recent activity and library additions. Dates can change.'};

    } catch (error) {
      if(options?.snapshotOnly || sort === 'want-to-play' || error && typeof error === 'object' && 'code' in error) throw error;
      console.warn('[Explore] Stored catalogue fallback', { type: error instanceof Error ? error.name : 'provider' });
    }
  }
  if (!items) {
    let compact: Awaited<ReturnType<typeof readCataloguePage>>;
    const fromIndex = (saved: NonNullable<Awaited<ReturnType<typeof import('./saved-genre').savedGenrePage>>>, verified: boolean):RawgListResponse => {
      const visible: RawgListGameItem[] = saved.items.filter(game=>genrePlacement(genre,game.genres,game.tags??[])).map(game => ({
        catalogueId: game.id, rawgId: game.rawgId ?? 0, slug: game.slug, name: game.title,
        ...selectCatalogueArtwork({ cover_image: game.coverImage, header_image: game.headerImage, steam_app_id: game.steamAppId }),
        tags: game.tags ?? [], released: game.releaseDate, tba: !game.releaseDate,
        earlyAccess: game.releaseStatus === 'early-access', metricSource: 'catalogue',
        verdictScore: game.score, rating: 0, ratingsCount: game.reviewCount, metacritic: null,
        added: 0, toplay: 0, playing: 0, owned: 0, platforms: game.platforms, genres: game.genres, screenshots: [], clip: null,
      }));
      return { count: saved.total, page, pageSize: saved.pageSize, hasNext: saved.hasMore, items: visible,
        source: 'catalogue', degraded: true, fallbackOrder: 'browse', definition: 'Genre matches in Browse relevance order.',
        notice: verified && genre!=='role-playing-games-rpg' ? 'Genre rankings are temporarily unavailable. Showing genre and tag matches in Browse order.'
          : 'Genre rankings are temporarily unavailable. Showing catalogue matches in Browse order.' };
    };
    try {
      // The installed SQL counts historical Early Access tags before slicing.
      // For the upcoming fallback, filter the smaller status/date pool before paging.
      // Stored dates can still point to Early Access. Reconcile reviewed launch
      // identities before filtering, ordering and paging the narrow recent cohort.
      compact = type === 'best-of-year' || type === 'recent' ? null : await measure('catalogue_query', () =>
        readCataloguePage(type,year,EXPLORE_GENRES[genre] || '',platform,type === 'all-time' ? 'default' : sort,page,pageSize,today));
    } catch (error) {
      const genreName = EXPLORE_GENRES[genre];
      if (type !== 'genre' || genreName==='Action' || sort !== 'default' || !genreName ||
        !error || typeof error !== 'object' || !(('code' in error && error.code==='57014') || (error instanceof Error && error.name==='TimeoutError'))) throw error;
      // The incumbent's database timeout must not trigger a second dynamic
      // ranking. A separately certified Browse projection can show matches
      // with explicit alternate ordering while the ranking is unavailable.
      const verified = (await import('./homepage-isr')).verifiedVercelHome();
      const saved = verified
        ? await (await import('./saved-genre')).savedGenrePage(genreName, platform, page, pageSize)
        : await (await import('./search')).readAuthoritativePreparedBrowse({
            query: '', genre: genreName, platform: (platform || 'All') as import('@/lib/types').Platform | 'All',
            year: '', monetization: 'All', sort: 'relevance', page,
          });
      if (!saved?.items.length) throw error;
      return fromIndex(saved,verified);
    }
    if (compact) {
      // A cached SQL page can predate the edition correction. Leave an
      // honest gap until its replacement arrives, without shifting page offsets.
      const visible=compact.rows.filter(row=>type!=="genre" || genrePlacement(genre,row.genres,row.tags)).filter(row=>!hasDisputedSteamEdition(row.slug,row.steam_app_id,row.id))
        .map(row=>projectExploreRow(row,now));
      return {count:compact.count,page,pageSize,hasNext:page*pageSize<compact.count,items:visible,source:'catalogue',
        fetchedAt:compact.fetchedAt,degraded:false,definition:definitions[type]};
    }
    const pool = await measure('legacy_pool', () => readCataloguePool(type, type === 'popular-in-year' ? year : 0, type === 'genre' ? genre : '', today,deadline));
    fetchedAt = pool.fetchedAt;
    items = pool.rows.filter(row=>type!=="genre" || genrePlacement(genre,row.genres,row.tags)).filter(row=>visibleCatalogueGame(row) && !hasDisputedSteamEdition(row.slug,row.steam_app_id,row.id)).map(row => ({
      catalogueId:row.id,rawgId: row.rawg_id || 0, slug: row.slug, name: row.title, ...selectCatalogueArtwork(row),tags:row.tags || [],
      released: row.release_date, tba: !row.release_date || type === 'best-of-year' && hasEarlyAccessSignal(row) && Boolean(row.release_date && row.release_date <= today), earlyAccess: hasEarlyAccessSignal(row),
      ...(type === 'best-of-year' ? { releaseTiming: resolveReleaseTiming(row.release_date, { upcoming: true,
        tba: hasEarlyAccessSignal(row) && Boolean(row.release_date && row.release_date <= today),
        evidence: getReviewedReleaseTiming(row.rawg_id, row.release_date),
      }) } : {}),
      metricSource: 'catalogue', verdictScore: mapGameRowAt(row, now).score, rankingScore: confidenceWeightedScore(row), catalogueAdded: row.created_at,
      rating: 0, ratingsCount: row.review_count || 0, metacritic: null, added: 0, toplay: 0, playing: 0, owned: 0,
      platforms: row.platforms || [], genres: row.genres || [], screenshots: [], clip: null,
    }));
  }
  if (type === 'best-of-year' && !options?.calendar && sort !== 'with-early-access') {
    items = items.filter(item => !item.earlyAccess && (sort !== 'confirmed' ||
      item.releaseTiming?.precision === 'day' && item.releaseTiming.value > today && !item.releaseTiming.value.endsWith('-12-31')));
  }
  items = sortExploreItems(items, 'default', type);
  if (type === 'genre' && sort === 'rating') items = items.filter(item => item.ratingsCount >= 100);
  if (type === 'all-time') items = items.slice(0, 250).map((item, index) => ({ ...item, rank: index + 1 }));
  const platforms = offeredPlatforms(items.map(item => item.platforms));
  if (platform) items = items.filter(item => item.platforms.some(name => name === platform || platform === 'Xbox Series X|S' && name === 'Xbox Series S/X'));
  if (type !== 'all-time' && sort !== 'confirmed' && sort !== 'with-early-access') items = sortExploreItems(items, sort, type);
  const offset = (page - 1) * pageSize;
  const visible = items.slice(offset, offset + pageSize);
  return { platforms, count: items.length, page, pageSize, hasNext: offset + pageSize < items.length, items: visible, source, fetchedAt,
    degraded: type === 'best-of-year',
    ...(type === 'best-of-year' && ['default','popular','confirmed','with-early-access'].includes(sort)
      ? { fallbackOrder: 'reviews', definition: 'Saved upcoming games ordered by review count. Review volume does not measure wishlists.' }
      : { definition: definitions[type] }) };
}
