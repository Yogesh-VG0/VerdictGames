import { rawgFetchJson } from './rawg-client.mjs';
import { isUpcomingSnapshot } from '../../src/lib/external/rawg-snapshot.mjs';
import { collectRawgPages } from '../../src/lib/external/rawg-discovery.mjs';
import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';

const rankingEndpoint = 'https://api.rawg.io/api/games/lists/popular';
const rankingWorstCaseAttempts = 14;
const rankingKey = (type, year) => `discovery:rawg:${type}:${year}:v1`;
export async function refreshDiscoverySnapshot(sql) {
  const now = new Date();
  const end = new Date(now); end.setUTCFullYear(end.getUTCFullYear() + 3);
  const result = await collectRawgPages(page => rawgFetchJson('/games', { timeoutMs: 8000, attempts: 2,
    params: { dates: `${now.toISOString().slice(0,10)},${end.toISOString().slice(0,10)}`, ordering: '-added', page_size: 40, page, exclude_additions: true } }),1000);
  if (!result.complete) throw new Error('Upcoming snapshot exceeds read budget');
  if (!isUpcomingSnapshot(result)) throw new Error('Invalid upcoming snapshot; previous value preserved');
  // Existing service-only cache, separate namespace; no new infrastructure.
  await sql`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
    VALUES ('discovery:rawg:upcoming:v1',${sql.json(result)},now(),now())
    ON CONFLICT(feed_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at`;
  return result.results.length;
}

/** The scheduled jobs share the existing maintenance queue. A failed or
 * deferred refresh preserves the last valid provider snapshot. */
export async function refreshCommunitySnapshots(sql, dueOnly = false) {
  const year=new Date().getUTCFullYear();
  const definitions=[['all-time',0],...Array.from({length:3},(_,index)=>['popular-in-year',year-index])];
  const saved = dueOnly ? await sql`SELECT feed_key, fetched_at FROM public.gx_cache
    WHERE feed_key IN ${sql(definitions.map(([type, releaseYear]) => rankingKey(type, releaseYear)))}` : [];
  const last = new Map(saved.map(row => [row.feed_key, Date.parse(row.fetched_at)]));
  const now = Date.now();
  const results=[];
  for(const [type,releaseYear] of definitions) {
    const key = rankingKey(type, releaseYear);
    if (dueOnly) {
      const age = now - last.get(key);
      if (age >= 0 && age < (releaseYear === 0 || releaseYear === year ? 4 : 24) * 3_600_000) continue;
      if (!hasOptionalMaintenanceFetchCapacity(rankingEndpoint, rankingWorstCaseAttempts)) break;
    }
    try {
      const payload=await collectRawgPages(page=>rawgFetchJson(`/games/lists/${type==='all-time'?'popular':'greatest'}`,{
        timeoutMs:8000,attempts:2,params:{discover:true,page,page_size:40,...(releaseYear?{year:releaseYear,ordering:'-added'}:{})},
      }),250);
      if(!payload.complete || !isUpcomingSnapshot(payload))throw new Error('Invalid community snapshot');
      await sql`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
        VALUES (${key},${sql.json(payload)},now(),now()) ON CONFLICT(feed_key)
        DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at`;
      results.push({type,year:releaseYear,rows:payload.results.length,ok:true});
    } catch(error) {
      // Infrastructure faults must reach the existing maintenance failure path.
      if(error?.code && /^[0-9A-Z]{5}$/.test(error.code))throw error;
      results.push({type,year:releaseYear,ok:false});
    }
  }
  return results;
}
