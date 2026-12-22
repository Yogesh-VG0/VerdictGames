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
  const index = buildDiscoveryIndex(permitted,new Map(),day);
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
}), ['discovery-public-v3',visibilityExclusions], {revalidate:86400,tags:['discovery-index']});

let current: {packed:string; index: ReturnType<typeof buildDiscoveryIndex> & { studios?: StudioEntry[] }} | undefined;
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
