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

const columns = rankColumns + ',confidence,score,monetization,is_free';
// The production Data API admits 1,000 rows. Keep keyset pagination serial
// and verify every page before replacing the shared last-good index.
const limit = 1000;

type Source = Parameters<typeof isPublicContentAllowed>[0] & {
  release_date?:string|null; release_status?:string|null; review_count?:number|null;
  explore_primary_safe?:boolean|null; is_provisional?:boolean|null;
  id:string; slug:string; developer:string|null; publisher:string|null; cover_image?:string|null;
  platforms:string[]|null; genres:string[]|null;
};

export async function prepareDiscoverySnapshot(denied:string[], read:(
  after:string, signal:AbortSignal
) => Promise<{data:Source[];count:number|null}>) {
  const signal = AbortSignal.timeout(45000);
  const games: Source[] = [];
  let total = 0;
  const day = new Date().toISOString().slice(0,10);
  do {
    signal.throwIfAborted();
    const {data,count} = await read(games.at(-1)?.id ?? '',signal);
    if (!games.length) {
      if (!count || !Number.isSafeInteger(count) || count > 12000) throw new Error('Invalid discovery coverage');
      total = count;
    }
    if (data.length !== Math.min(limit,total-games.length)) throw new Error('Partial discovery page');
    for (const row of data) {
      if (denied.includes(row.id) || row.id <= (games.at(-1)?.id ?? '')) throw new Error('Discovery identity drift');
      games.push(row);
    }
  } while (games.length < total);
  const permitted = games.filter(isPublicContentAllowed).map(row => ({
    ...row, developer:row.developer ?? '', publisher:row.publisher ?? '',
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
const snapshot = unstable_cache(async (denied:string[]) => prepareDiscoverySnapshot(denied,async (after,signal) => {
  let query = getPublicSupabase().from('games').select(columns,after ? {} : {count:'exact'})
    .not('id','in','('+denied.join(',')+')').order('id').limit(limit);
  if (after) query = query.gt('id',after);
  const {data,error,count} = await query.abortSignal(signal);
  if (error) throw error;
  return {data:data as unknown as Source[],count};
}), ['discovery-public-v5',visibilityExclusions], {revalidate:86400,tags:['discovery-index']});

let current: {packed:string; index: ReturnType<typeof buildDiscoveryIndex> & ReturnType<typeof browseFacets> & { studios?: StudioEntry[] }} | undefined;
let inflight: Promise<string> | undefined;
async function readIndex() {
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  inflight ??= snapshot(denied).finally(()=>{inflight=undefined;});
  const packed = await inflight;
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
    if (game.explore_primary_safe === false || hasUnavailableStatus(game)) return;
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
      if (!future && (game.review_count ?? 0)>=100) add('annual:'+key,year);
    }
  });
  browse.sort((a,b) => (byId.get(rows[b].id)?.review_count ?? 0) - (byId.get(rows[a].id)?.review_count ?? 0) || a-b);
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
