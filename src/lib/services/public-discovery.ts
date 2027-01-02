import { genreRanks } from './genre-ranks';
import { matchingCounts, savedRatingCounts, type RatingCounts } from './saved-rating-counts';
import { savedChartTypes, savedModes, type SavedModes } from './saved-chart-types';
import { createHash } from 'node:crypto';
import { completeDiscoverySources } from './complete-discovery-sources';
export { completeDiscoverySources } from './complete-discovery-sources';
import { discoveryWindows } from './catalogue-window';
import { catalogueProjection } from './catalogue-projection';
import { reviewedSpelling, unreviewedSpellings } from '../utils/catalogue-spelling.mjs';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';
import { hasEarlyAccessSignal, hasKnownFullRelease, hasUnavailableStatus, hasUnreleasedStatus } from '../utils/release-status';
import { reconcileStoreRelease } from '../utils/store-release-history.mjs';
import { buildStudioDirectory, type StudioEntry } from './studio-directory';
import { packSnapshot, unpackSnapshot } from './discovery-codec';
import { unstable_cache } from 'next/cache';
import { buildSearchApiPath, searchGamesStateToFilters, type SearchGamesState } from '@/lib/search';
import { getPublicSupabase } from '@/lib/supabase/public';
import { isPublicContentAllowed } from '@/lib/utils/public-safety.mjs';
import { matchTitles } from '../utils/search-match.mjs';
import { buildDiscoveryIndex, selectDiscoveryPage } from './public-discovery-index.mjs';
import { checkedExclusions, rankColumns } from './public-verdict-ranks';
import { visibilityExclusions } from '../catalogue-admission';
import { evidenceRevision } from './evidence-revision';
import { reviewedPendingCatalogueReleases } from './reviewed-catalogue-releases';
import { finishAfterResponse, readCurrentOrSaved, readSavedOnly, requireSavedSnapshot, sharePending } from './saved-snapshot';

const columns = rankColumns + ',confidence,score,monetization,is_free';
const compact = catalogueProjection(columns.split(',').filter(key => key !== 'description').join(','));
const classified = catalogueProjection(columns);
// The production Data API admits 1,000 rows. Keep keyset pagination serial
// and verify every page before replacing the shared last-good index.
const limit = 1000;

type Source = Parameters<typeof isPublicContentAllowed>[0] & {
  igdb_id?:number|null;
  release_date?:string|null; release_status?:string|null; review_count?:number|null;
  explore_primary_safe?:boolean|null; is_provisional?:boolean|null;
  id:string; slug:string; developer:string|null; publisher:string|null; cover_image?:string|null;
  explore_early_access?:boolean|null; platforms:string[]|null; genres:string[]|null;
};

type FullRows = (ids:string[], signal:AbortSignal) => Promise<Source[]>;

export async function prepareDiscoverySnapshot(denied:string[], read:(
  after:string, signal:AbortSignal, size:number
) => Promise<{data:Source[];count:number|null}>, day = new Date().toISOString().slice(0,10), readFull?: FullRows, savedTypes = new Map(), modes:SavedModes = new Map(), counts:RatingCounts = new Map()) {
  const signal = AbortSignal.timeout(45000);
  const startedAt=Date.now();
  const games: Source[] = [];
  let total = 0;
  let size = limit;
  do {
    signal.throwIfAborted();
    let result;
    try {
      result = await read(games.at(-1)?.id ?? '',signal,size);
    } catch (error) {
      // As in the sitemap collector, shrink once and resume at the last
      // verified key. Never repeat a completed page or retry an abort.
      if (size !== limit || signal.aborted || !error || typeof error !== 'object' ||
          !('code' in error) || error.code !== '57014' ||
          !('message' in error) || !/statement timeout/i.test(String(error.message))) throw error;
      size = limit / 2;
      continue;
    }
    const {data,count} = result;
    if (!games.length) {
      if (!count || !Number.isSafeInteger(count) || count > 40000) throw new Error('Invalid discovery coverage');
      total = count;
    }
    if (data.length !== Math.min(size,total-games.length)) throw new Error('Partial discovery page');
    for (const row of data) {
      if (denied.includes(row.id) || row.id <= (games.at(-1)?.id ?? '')) throw new Error('Discovery identity drift');
      games.push(row);
    }
  } while (!total || games.length < total);
  const sources = readFull ? await completeDiscoverySources(games,signal,readFull) : games;
  const allowed = sources.filter(isPublicContentAllowed);
  const pending = unreviewedSpellings(allowed);
  if (pending.length) console.warn('[Discovery] Shared Steam titles awaiting ownership review',pending.length,pending.slice(0,10));
  const permitted = allowed.filter(row => !reviewedSpelling(row)).map(row => ({
    // Historical app counts must not create review floors, annual eligibility or popularity weight.
    ...row, ...matchingCounts(counts,row), description: undefined, review_count: discoveryReviews(row),
    developer:row.developer ?? '', publisher:row.publisher ?? '',
    platforms:row.platforms ?? [], genres:row.genres ?? [],
  }));
  const evidence = new Map(permitted.flatMap(row => {
    const saved = modes.get(row.id);
    return saved ? [[row.id,{source:'igdb',slug:row.slug,...saved}] as const] : [];
  }));
  const base = buildDiscoveryIndex(permitted,evidence,day,savedTypes,true);
  const index = { ...base, ...browseFacets(permitted,base.rows,day) };
  const ranks = genreRanks(permitted,base.rows,day);
  for (const key of ['highest-rated-v2','most-reviewed-v2','hidden-gems-v2','co-op-v1','multiplayer-v1','review-counts-v1'])
    if (!index.witnesses.includes(key)) throw new Error('Incomplete discovery evidence');
  // A directory must never push the existing chart cache past its limit.
  const studios = buildStudioDirectory(permitted, true);
  // Optional ranking offsets must never displace a directory or prevent publication.
  // Already classified and read under public RLS. Embed only the first four
  // pages, without descriptions or another database request. Never discard
  // the order if the extra cards do not fit the snapshot.
  const firstIds = new Set(ranks.top.slice(0,96).map(({offset})=>base.rows[offset].id));
  const cards = permitted.filter(game=>firstIds.has(game.id));
  const ranked = { ...index, studios, genreRanks:ranks };
  const extended = packSnapshot({...ranked, actionCards:{startedAt,cards}}) ??
    packSnapshot(ranked) ?? packSnapshot({ ...index, studios });
  if (extended) return extended;
  const compactDirectory = packSnapshot({...index,studios:buildStudioDirectory(permitted)});
  if (compactDirectory) return compactDirectory;
  const original = packSnapshot(index);
  if (!original) throw new Error('Discovery snapshot exceeds cache budget');
  return original;
}

// One anonymous snapshot shared across filter combinations. Failed refreshes
// throw before the cached value changes. Admission still runs on every route.
// Next adds the callback source to the key, and the page and route bundles
// minify it differently. A bound callback has one native representation, so
// both share this entry and it survives a deployment. The explicit key parts
// identify the shape and the reviewed evidence.
const snapshot = unstable_cache((async (denied:string[], {day:utcDay}: ReturnType<typeof discoveryWindows>['current']) => {
  requireSavedSnapshot();
  return prepareDiscoverySnapshot(denied,async (after,signal,size) => {
  let query = getPublicSupabase().from('games').select(compact.select,after ? {} : {count:'exact'})
    .not('id','in','('+denied.join(',')+')').order('id').limit(size);
  if (after) query = query.gt('id',after);
  const {data,error,count} = await query.abortSignal(signal);
  if (error) throw error;
  return {data:compact.decode<Source>(data),count};
},utcDay,async (ids,signal) => {
  const {data,error} = await getPublicSupabase().from('games').select(classified.select)
    .in('id',ids).not('id','in','('+denied.join(',')+')').order('id').limit(ids.length).abortSignal(signal);
  if (error) throw error;
  return classified.decode<Source>(data);
}, ...await Promise.all([savedChartTypes(),savedModes(),savedRatingCounts()]));
}).bind(null), ['discovery-public-v14',visibilityExclusions,evidenceRevision], {revalidate:21600,tags:['discovery-index','public-explore']});

// The previous release used a bound callback with this same native cache
// identity. During rollout, prefer the current v11 window over older data.
// Never rebuild or write compact data under a key a rollback would read.
const legacy = unstable_cache((async ():Promise<string> => {
  throw Error('No saved snapshot');
}).bind(null) as typeof snapshot, ['discovery-public-v11',visibilityExclusions,evidenceRevision],
{revalidate:21600,tags:['discovery-index','public-explore']});

async function savedFallback(denied:string[], windows:ReturnType<typeof discoveryWindows>) {
  // Never join a pending build from a saved-only read. A v10 cache miss
  // cannot start a build because its callback unconditionally throws.
  for (const [reader,window] of [[legacy,windows.current],[snapshot,windows.previous]] as const) {
    try {
      return await readSavedOnly(() => reader(denied,window));
    } catch (error) {
      const { unstable_rethrow } = await import('next/navigation');
      unstable_rethrow(error);
    }
  }
  return readSavedOnly(() => legacy(denied,windows.previous));
}

type Index = ReturnType<typeof buildDiscoveryIndex> & ReturnType<typeof browseFacets> & { studios?: StudioEntry[]; genreRanks?: ReturnType<typeof genreRanks>; actionCards?:{startedAt:number;cards:Source[]} };
type YearOptions = {all:number[]; released:number[]; upcoming:number[]};
type Snapshot = {packed:string; reuse?: {key:string; started:number}};

// Retain only one snapshot. A successful current-window read
// may skip remote cache I/O for one Search freshness interval. The deadline
// never slides and saved-only or previous-window reads never seed reuse.
let current: (Snapshot & { index?: Index; options?: YearOptions }) | undefined;
const shareBuild = sharePending<string>();
async function readSnapshot(): Promise<Snapshot> {
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  const started = Date.now();
  const windows = discoveryWindows(started);
  const key = JSON.stringify([denied,windows.current.id,evidenceRevision]);
  if (current?.reuse?.key === key && started >= current.reuse.started &&
      started - current.reuse.started < 300_000) return current;
  const build = shareBuild(key, () => snapshot(denied,windows.current));
  const result = await readCurrentOrSaved(
    build.then(packed => ({packed, fresh:true})),
    async () => ({packed:await savedFallback(denied,windows), fresh:false}),
    finishAfterResponse);
  return {packed:result.packed, reuse:result.fresh ? {key,started} : undefined};
}

function complete(index:Index) {
  return index?.rows?.length && index.years && Array.isArray(index.browse) && Array.isArray(index.upcoming) &&
    Array.isArray(index.witnesses) && /^[0-9a-f]{64}$/.test(index.revision);
}

function fullIndex({packed,reuse}:Snapshot) {
  const index = decodeIndex(packed);
  if (reuse && current && complete(index)) current.reuse = reuse;
  return index;
}

async function readIndex() {
  return fullIndex(await readSnapshot());
}

function yearOptions({years}:Index):YearOptions {
  return {all:years['all:All'] ?? [], released:years['released:All'] ?? [], upcoming:years['upcoming:All'] ?? []};
}

type YearDirectory = {hash:string; options:YearOptions};
const shareYears = sharePending<YearOptions>();
function validOptions(options:YearOptions) {
  return (['all','released','upcoming'] as const).every(key => {
    const years = options?.[key];
    return Array.isArray(years) && years.every((year,i) => Number.isInteger(year) &&
      year >= 0 && year <= 9999 && (!i || years[i-1] > year));
  });
}
function verifiedOptions(index:Index) {
  if (!complete(index)) throw Error('Incomplete year directory');
  const options = yearOptions(index);
  if (!validOptions(options)) throw Error('Invalid year directory');
  return options;
}

async function readYears(packed:string, hash:string) {
  let built: Promise<YearDirectory> | undefined;
  const verify = async () => {
    return {hash,options:verifiedOptions(decodeIndex(packed))};
  };
  const build = (() => built ??= verify()).bind(null);
  try {
    const hit = await unstable_cache(build, ['discovery-years-v1',hash],
      {revalidate:21600,tags:['discovery-index','public-explore']})();
    if (hit?.hash === hash && validOptions(hit.options)) {
      const {all,released,upcoming} = hit.options;
      return {all,released,upcoming};
    }
  } catch (error) {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
  }
  // A malformed directory or a cache outage can still use the source.
  // A failed decoder is never retried or silently treated as empty.
  return (await build()).options;
}

export async function catalogueYearOptions():Promise<YearOptions> {
  const source = await readSnapshot();
  const {packed,reuse} = source;
  // Let full consumers awaiting this same snapshot publish their decoded
  // object first. A full Browse request then needs no year cache lookup.
  if (current?.packed !== packed) await Promise.resolve();
  if (!packed.startsWith('b1.')) return yearOptions(fullIndex(source));
  if (!reuse) return verifiedOptions(decodeIndex(packed));
  if (current?.packed === packed && current.index) {
    const options = verifiedOptions(current.index);
    current.reuse = reuse;
    return options;
  }
  if (current?.packed === packed && current.options) {
    current.reuse = reuse;
    return current.options;
  }
  // Hash the complete frame, never its unverified digest field. Only a full
  // decoder pass can populate this entry. The source read has already exited
  // unstable_cache, and the derived callback does no I/O or database work.
  const hash = createHash('sha256').update(packed).digest('hex');
  const options = await shareYears(hash, () => readYears(packed,hash));
  if (current?.packed === packed) current.reuse = reuse;
  else current = {packed,options,reuse};
  return options;
}

// Never join a full index build or start one after a ranking timeout. The
// saved-only guard runs inside each cached builder, including on a cold miss.
export async function savedBrowseIndex(currentOnly=false) {
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  const windows = discoveryWindows(Date.now());
  if (currentOnly) {
    const key=JSON.stringify([denied,windows.current.id,evidenceRevision]);
    if (current?.reuse?.key===key && current.index && Date.now()>=current.reuse.started &&
        Date.now()-current.reuse.started<300_000) return current.index;
    const started=Date.now();
    const packed=await readSavedOnly(() => snapshot(denied,windows.current));
    return fullIndex({packed,reuse:{key,started}});
  }
  const packed = await readSavedOnly(() => snapshot(denied,windows.current)).catch(async error => {
    const { unstable_rethrow } = await import('next/navigation');
    unstable_rethrow(error);
    return savedFallback(denied,windows);
  });
  return decodeIndex(packed);
}

function decodeIndex(packed: string) {
  if (current?.packed === packed && current.index) return current.index;
  const index:Index = unpackSnapshot(packed);
  current = {packed,index};
  return index;
}

export async function publicStudioDirectory() {
  const { studios } = await readIndex();
  if (!studios?.length) throw new Error('Verified studio directory unavailable');
  return studios;
}

export async function publicDiscoveryPage(state:SearchGamesState) {
  const index = await readIndex();
  const params = new URL(buildSearchApiPath(searchGamesStateToFilters(state)),'https://www.verdict.games').searchParams;
  // Only the local visibility-filtered snapshot walks the entire result set.
  // External cursor responses retain their existing page-only count contract.
  const { matchedCount, ...page } = selectDiscoveryPage(index,params);
  if (state.sort==='catalogue-rank') verifiedRankIndex(index);
  const proof = state.sort==='highest-rated' ? verifiedRankIndex(index).rankProof : undefined;
  const items=page.items.map(item=>({...item,proof:proof?.[item.id]}));
  return {...page,items,total:matchedCount,totalIsExact:true,expiresAt:Date.now()+12000};
}


type YearScope = 'released'|'upcoming'|'annual'|'all';
type DirectoryRow = {id:string; postings:(string|number)[][]};

function discoveryReviews(row: Source) {
  return isLegacySharedSteamListing(row.slug,row.steam_app_id) ? 0 : row.review_count ?? 0;
}

// Store only offsets into the checked identity list and distinct years per platform.
export function browseFacets(games:Source[], rows:DirectoryRow[], day:string) {
  const byId = new Map(games.map(game => [game.id,game]));
  const browse:number[] = [];
  const upcoming:number[] = [];
  const years = new Map<string, Set<number>>();
  const add = (key:string, year:number) => {
    if (!years.has(key)) years.set(key,new Set());
    years.get(key)!.add(year);
  };
  rows.forEach(({id},offset) => {
    const source = byId.get(id)!;
    const game = { ...reconcileStoreRelease(source), tags:Array.isArray(source.tags) ? source.tags.filter((tag):tag is string=>typeof tag==='string') : [] };
    if (reviewedSpelling(source) || game.explore_primary_safe === false || hasUnavailableStatus(game)) return;
    browse.push(offset);
    // The same admission as the Upcoming query, evaluated once for the index.
    if (game.release_date && game.release_date > day || hasUnreleasedStatus(game) || hasEarlyAccessSignal(game) ||
        (source.explore_early_access && !hasKnownFullRelease(game)) || reviewedPendingCatalogueReleases.some(entry => entry.slug === source.slug)) upcoming.push(offset);
    const date = game.release_date;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10)!==date) return;
    const future = date > day;
    if (future ? hasKnownFullRelease(game) : hasUnreleasedStatus(game) || hasEarlyAccessSignal(game) || game.is_provisional) return;
    const year = Number(date.slice(0,4));
    for (const platform of ['All',...(game.platforms ?? [])]) {
      const key = platform === 'Xbox Series S/X' ? 'Xbox Series X|S' : platform;
      add('all:'+key,year);
      add((future?'upcoming:':'released:')+key,year);
      if (!future && discoveryReviews(source)>=100) add('annual:'+key,year);
    }
  });
  browse.sort((a,b) => discoveryReviews(byId.get(rows[b].id)!) - discoveryReviews(byId.get(rows[a].id)!) || a-b);
  return {browse, upcoming, years:Object.fromEntries([...years].map(([key,set])=>[key,[...set].sort((a,b)=>b-a)])) as Record<string,number[]>};
}

export async function catalogueYears(scope:YearScope='all',platform='All'):Promise<number[]> {
  return (await readIndex()).years[scope+':'+(platform || 'All')] ?? [];
}

/** Exact candidates for the Upcoming list. The equivalent query mixes five
 * alternatives, so PostgreSQL reads every game and exceeds the public limit. */
export async function upcomingCandidateIds() {
  const {upcoming,rows} = await readIndex();
  return upcoming.map(offset => rows[offset].id as string);
}

/** Titles the literal database search misses. Uses the shared public index. */
export async function catalogueTitleIds(query:string, state:SearchGamesState) {
  const {rows} = await readIndex();
  const allowed = await catalogueBrowseIds({...state,query:''});
  const byId = new Map(rows.map(row => [row.id as string,row.slug as string]));
  return matchTitles(allowed.map(id => ({id,slug:byId.get(id)!})),query).map(row => row.id);
}

/** Whether the words name a studio, so a title match alone would be incomplete. */
export async function namesStudio(query:string) {
  const words = query.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  if (words.length < 3) return false;
  const {studios} = await readIndex();
  // Without a directory the caller keeps the full database search.
  return !studios || studios.some(({name}) => {
    const studio = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    return studio.startsWith(words) || (' ' + studio).includes(' ' + words + ' ') || studio.replaceAll(' ','') === words.replaceAll(' ','');
  });
}

export async function catalogueBrowseIds(state:SearchGamesState) {
  const {browse,rows} = await readIndex();
  const families:Record<string,string[]> = {
    'PlayStation 5':['PlayStation 4','PlayStation 5'],
    'Xbox Series X|S':['Xbox One','Xbox Series X|S','Xbox Series S/X'],
    'Nintendo Switch':['Nintendo Switch','Nintendo Switch 2'],
  };
  const platforms = (families[state.platform] ?? [state.platform]).map(value=>value.toLowerCase());
  return browse.filter(offset=>{
    const {postings} = rows[offset] as DirectoryRow;
    const matches = (kind:string, values:string[])=>postings.some(([k,v])=>k===kind && values.includes(String(v)));
    return (state.platform==='All' || matches('platform',platforms)) &&
      (!state.genre || (matches('genre',[state.genre.toLowerCase()]) &&
        !(state.genre.toLowerCase()==='adventure' && matches('genre',['rpg']) && matches('genre',['strategy'])))) &&
      (!state.year || matches('year',[state.year])) &&
      (state.monetization==='All' || matches('monetization',[state.monetization.toLowerCase()]));
  }).map(offset=>rows[offset].id as string);
}

type RankedCard = {id:string;slug:string;rank:number;platforms:string[]};
type WeightedIndex = Index & {rankProof:Record<string,[number,number,number]>; leaders:RankedCard[]};
function verifiedRankIndex(index:Index):WeightedIndex {
  if(!index.witnesses.includes('weighted-v1') || !index.rankProof || !index.leaders)
    throw Error('Weighted snapshot not available');
  return index as WeightedIndex;
}
export async function rankedLeaders() {
  const index=verifiedRankIndex(await readIndex());
  if(index.leaders.length!==250 || new Set(index.leaders.map(g=>g.id)).size!==250)
    throw Error('Incomplete weighted ranking');
  return index.leaders.map((g,i)=>({...g,rank:i+1,proof:index.rankProof[g.id]}));
}
