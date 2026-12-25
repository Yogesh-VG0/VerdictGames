import { reviewedSpelling, unreviewedSpellings } from '../utils/catalogue-spelling.mjs';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';
import { hasEarlyAccessSignal, hasKnownFullRelease, hasUnavailableStatus, hasUnreleasedStatus } from '../utils/release-status';
import { reconcileStoreRelease } from '../utils/store-release-history.mjs';
import { buildStudioDirectory, type StudioEntry } from './studio-directory';
import { gzipSync, gunzipSync } from 'node:zlib';
import { unstable_cache } from 'next/cache';
import { buildSearchApiPath, searchGamesStateToFilters, type SearchGamesState } from '@/lib/search';
import { getPublicSupabase } from '@/lib/supabase/public';
import { isPublicContentAllowed } from '@/lib/utils/public-safety.mjs';
import { buildDiscoveryIndex, selectDiscoveryPage } from './public-discovery-index.mjs';
import { checkedExclusions, rankColumns } from './public-verdict-ranks';
import { visibilityExclusions } from '../catalogue-admission';
import { evidenceRevision } from './evidence-revision';
import { AsyncLocalStorage } from 'node:async_hooks';
import { after } from 'next/server';

const columns = rankColumns + ',confidence,score,monetization,is_free';
const compactColumns = columns.split(',').filter(key => key !== 'description').join(',');
// The production Data API admits 1,000 rows. Keep keyset pagination serial
// and verify every page before replacing the shared last-good index.
const limit = 1000;

type Source = Parameters<typeof isPublicContentAllowed>[0] & {
  release_date?:string|null; release_status?:string|null; review_count?:number|null;
  explore_primary_safe?:boolean|null; is_provisional?:boolean|null;
  id:string; slug:string; developer:string|null; publisher:string|null; cover_image?:string|null;
  platforms:string[]|null; genres:string[]|null;
};

// The existing before-write classifier checks description, title, tags and
// genres. A false value can also mean an edition, so it cannot be treated as
// an exclusion. Read those rows and any unclassified rows in full. Never
// combine evidence from a later description with a different game's metadata.
type FullRows = (ids:string[], signal:AbortSignal) => Promise<Source[]>;

export async function completeDiscoverySources(games:Source[], signal:AbortSignal, readFull:FullRows) {
  const missing = games.filter(game => game.explore_primary_safe !== true);
  const complete = new Map<string,Source>();
  // Keep the PostgREST URL below the proxy limit. Serial, two requests for
  // the 253 exceptions in the December catalogue. The verified IDs already
  // passed the withdrawal and ordering checks in the initial scan.
  for (let i=0;i<missing.length;i+=128) {
    signal.throwIfAborted();
    const ids = missing.slice(i,i+128).map(row => row.id);
    const rows = await readFull(ids,signal);
    if (rows.length !== ids.length) throw new Error('Incomplete discovery classification');
    rows.forEach((row,j) => {
      if (row.id !== ids[j] || row.description !== null && typeof row.description !== 'string')
        throw new Error('Invalid discovery classification');
      complete.set(row.id,row);
    });
  }
  return games.map(game => complete.get(game.id) ?? game);
}

export async function prepareDiscoverySnapshot(denied:string[], read:(
  after:string, signal:AbortSignal, size:number
) => Promise<{data:Source[];count:number|null}>, day = new Date().toISOString().slice(0,10), readFull?: FullRows) {
  const signal = AbortSignal.timeout(45000);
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
      if (!count || !Number.isSafeInteger(count) || count > 12000) throw new Error('Invalid discovery coverage');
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
    ...row, description: undefined, review_count: discoveryReviews(row),
    developer:row.developer ?? '', publisher:row.publisher ?? '',
    platforms:row.platforms ?? [], genres:row.genres ?? [],
  }));
  const base = buildDiscoveryIndex(permitted,new Map(),day);
  const index = { ...base, ...browseFacets(permitted,base.rows,day) };
  for (const key of ['highest-rated-v2','most-reviewed-v2','hidden-gems-v2','co-op-v1','multiplayer-v1','review-counts-v1'])
    if (!index.witnesses.includes(key)) throw new Error('Incomplete discovery evidence');
  // A directory must never push the existing chart cache past its limit.
  const studios = buildStudioDirectory(permitted);
  const extended = packSnapshot({ ...index, studios });
  if (extended) return extended;
  const original = packSnapshot(index);
  if (!original) throw new Error('Discovery snapshot exceeds cache budget');
  return original;
}

function packSnapshot(index: object) {
  const bytes = Buffer.from(JSON.stringify(index));
  if (bytes.length > 16000000) return null;
  const packed = gzipSync(bytes).toString('base64');
  return packed.length <= 1500000 ? packed : null;
}

// One anonymous snapshot shared across filter combinations. Failed refreshes
// throw before the cached value changes. Admission still runs on every route.
// Next adds the callback source to the key, and the page and route bundles
// minify it differently. A bound callback has one native representation, so
// both share this entry and it survives a deployment. The explicit key parts
// identify the shape and the reviewed evidence.
const snapshot = unstable_cache((async (denied:string[], utcDay:string) => {
  if (savedOnly.getStore()) throw new Error('No saved discovery snapshot');
  return prepareDiscoverySnapshot(denied,async (after,signal,size) => {
  let query = getPublicSupabase().from('games').select(compactColumns,after ? {} : {count:'exact'})
    .not('id','in','('+denied.join(',')+')').order('id').limit(size);
  if (after) query = query.gt('id',after);
  const {data,error,count} = await query.abortSignal(signal);
  if (error) throw error;
  return {data:data as unknown as Source[],count};
},utcDay,async (ids,signal) => {
  const {data,error} = await getPublicSupabase().from('games').select(columns)
    .in('id',ids).not('id','in','('+denied.join(',')+')').order('id').limit(ids.length).abortSignal(signal);
  if (error) throw error;
  return data as unknown as Source[];
});
}).bind(null), ['discovery-public-v8',visibilityExclusions,evidenceRevision], {revalidate:21600,tags:['discovery-index','public-explore']});

const savedOnly = new AsyncLocalStorage<true>();
const DISCOVERY_WAIT_MS = 1200;

/** Prefer today's snapshot. When it is still being built or its refresh
 * failed, use yesterday's complete one. Never start a build for a past day. */
export async function readCurrentOrSaved<T>(today:Promise<T>, saved:()=>Promise<T>, keepAlive:(work:Promise<unknown>)=>void, wait = DISCOVERY_WAIT_MS):Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    today.then(value => ({value}), () => 'failed' as const),
    new Promise<'pending'>(resolve => { timer = setTimeout(resolve,wait,'pending'); }),
  ]).finally(() => clearTimeout(timer));
  if (typeof settled === 'object') return settled.value;
  const previous = await saved().then(value => ({value}), () => undefined);
  if (!previous) return today;
  keepAlive(today.catch(() => undefined));
  return previous.value;
}

function finishAfterResponse(work:Promise<unknown>) {
  // Static generation and tests have no response to extend.
  try { after(() => work); } catch { void work; }
}

let current: {packed:string; index: ReturnType<typeof buildDiscoveryIndex> & ReturnType<typeof browseFacets> & { studios?: StudioEntry[] }} | undefined;
let inflight: {day:string; work:Promise<string>} | undefined;
async function readIndex() {
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0,10);
  if (inflight?.day !== day) {
    const entry = {day, work:snapshot(denied,day).finally(()=>{ if (inflight === entry) inflight=undefined; })};
    inflight = entry;
  }
  const yesterday = new Date(now-86400000).toISOString().slice(0,10);
  const packed = await readCurrentOrSaved(inflight.work,
    () => savedOnly.run(true,() => snapshot(denied,yesterday)), finishAfterResponse);
  if (current?.packed !== packed) {
    const index = JSON.parse(gunzipSync(Buffer.from(packed,'base64'),{maxOutputLength:16000000}).toString('utf8'));
    current = {packed,index};
  }
  return current.index;
}

export async function publicStudioDirectory() {
  const { studios } = await readIndex();
  if (!studios?.length) throw new Error('Verified studio directory unavailable');
  return studios;
}

export async function publicDiscoveryPage(state:SearchGamesState) {
  const index = await readIndex();
  const params = new URL(buildSearchApiPath(searchGamesStateToFilters(state)),'https://www.verdict.games').searchParams;
  return {...selectDiscoveryPage(index,params),expiresAt:Date.now()+12000};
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
  return {browse, years:Object.fromEntries([...years].map(([key,set])=>[key,[...set].sort((a,b)=>b-a)])) as Record<string,number[]>};
}

export async function catalogueYears(scope:YearScope='all',platform='All'):Promise<number[]> {
  return (await readIndex()).years[scope+':'+(platform || 'All')] ?? [];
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
      (!state.genre || matches('genre',[state.genre.toLowerCase()])) &&
      (!state.year || matches('year',[state.year])) &&
      (state.monetization==='All' || matches('monetization',[state.monetization.toLowerCase()]));
  }).map(offset=>rows[offset].id as string);
}
