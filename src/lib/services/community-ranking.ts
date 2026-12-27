import { eligibleHeroDiscoveryItems } from '@/lib/utils/homepageHero';
import { createRelatedReadCoalescer } from './related-read';
import { unstable_cache } from 'next/cache';
import { getRawgCommunityRanking } from '@/lib/external/rawg';
import { getServerSupabase } from '@/lib/supabase/server';
import { isUpcomingSnapshot } from '@/lib/external/rawg-snapshot.mjs';

async function loadStoredCommunityRanking(type:'all-time'|'popular-in-year',year:number) {
  // Same existing service-only durable cache; public requests never write it.
  let stored;
  if(process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const {data,error}=await getServerSupabase().from('gx_cache').select('payload,fetched_at')
        .eq('feed_key',`discovery:rawg:${type}:${year}:v1`).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
      if(!error && data && isUpcomingSnapshot(data.payload) && data.payload.complete===true
        && data.payload.count===data.payload.results.length && data.payload.results.length<=250 && new Set(data.payload.results.map(row=>row.id)).size===data.payload.results.length
        && Date.parse(data.fetched_at)<=Date.now()) {
        stored={results:data.payload.results,fetchedAt:data.fetched_at};
      }
    } catch { /* Try RAWG directly if the durable cache cannot be read. */ }
  }
  return stored;
}
// Share only the pending public snapshot. Home uses the saved copy only,
// even when Explore is fetching a newer cohort from the provider.
const pendingSnapshot = createRelatedReadCoalescer<Awaited<ReturnType<typeof loadStoredCommunityRanking>>>();
export function readStoredCommunityRanking(type: 'all-time' | 'popular-in-year', year: number) {
  return pendingSnapshot(`${type}:${year}`, () => loadStoredCommunityRanking(type, year));
}

async function read(type:'all-time'|'popular-in-year',year:number) {
  const stored=await readStoredCommunityRanking(type,year);
  if(stored && Date.now()-Date.parse(stored.fetchedAt)<21600_000)return stored;
  try {
    const value=await getRawgCommunityRanking(type,year);
    if(!value.complete || !isUpcomingSnapshot(value))throw new Error('Incomplete community ranking');
    return {results:value.results,fetchedAt:new Date().toISOString()};
  } catch(error) {if(stored)return stored;throw error;}
}
// Key the release window by the same UTC day used to choose the hero.
// Keep every eligible row. The upcoming feed wins duplicate IDs and may
// change the final four picks. Explore still needs the complete cohort.
export const readHomepageReleaseRanking = unstable_cache(async (day: string) => {
  const stored = await readStoredCommunityRanking('popular-in-year', Number(day.slice(0, 4)));
  if (!stored) return null;
  return {
    fetchedAt: stored.fetchedAt,
    results: eligibleHeroDiscoveryItems(stored.results, day),
  };
}, ['homepage-release-ranking-v2'], { revalidate: 300, tags: ['public-explore'] });
// Run inside the cache loader so stale background refreshes also join.
const pendingRanking = createRelatedReadCoalescer<Awaited<ReturnType<typeof read>>>();
const cached=unstable_cache((type: 'all-time' | 'popular-in-year', year: number) =>
  pendingRanking(`${type}:${year}`, () => read(type, year)),['rawg-community-ranking-v2'],{revalidate:21600,tags:['public-explore']});
export function readCommunityRanking(type:'all-time'|'popular-in-year',year:number) {
  const normalizedYear=type==='all-time'?0:year;
  if(type==='popular-in-year' && (!Number.isInteger(year) || year<1970 || year>new Date().getUTCFullYear()+1))throw new Error('Invalid ranking year');
  // At most one key per validated year plus All-Time; pages/platforms/sorts
  // share the same compact cohort. Historical filters must not repeatedly
  // spend seven provider reads merely because a different platform was chosen.
  return cached(type,normalizedYear);
}
