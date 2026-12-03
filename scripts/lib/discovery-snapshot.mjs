import { rawgFetchJson } from './rawg-client.mjs';
import { isUpcomingSnapshot } from '../../src/lib/external/rawg-snapshot.mjs';
import { collectRawgPages } from '../../src/lib/external/rawg-discovery.mjs';
import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';
import { selectEssentialDiscoveryGames } from './essential-discovery.mjs';
import { isPublicRawgContentAllowed } from '../../src/lib/utils/public-safety.mjs';

const rankingEndpoint = 'https://api.rawg.io/api/games/lists/popular';
const rankingWorstCaseAttempts = 14;
const rankingKey = (type, year) => `discovery:rawg:${type}:${year}:v1`;
export async function refreshDiscoverySnapshot(sql, onSnapshot) {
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
  if (onSnapshot) await onSnapshot(result);
  return result.results.length;
}

/** Keep proposed new games in the existing private provider cache. Publication
 * must still establish canonical identity, alias ownership and visibility. */
export async function stageCatalogueDiscovery(sql, snapshot) {
  if (!isUpcomingSnapshot(snapshot) || !snapshot.complete || snapshot.count !== snapshot.results.length) {
    throw new Error('Discovery candidates require a complete source snapshot');
  }
  const eligible = snapshot.results.filter(row => /^[a-z0-9-]{1,100}$/.test(row.slug) && isPublicRawgContentAllowed(row));
  return sql.begin(async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const selected = await selectEssentialDiscoveryGames(tx, eligible);
    const reserved = selected.length ? await tx`SELECT slug FROM public.games WHERE slug=ANY(${selected.map(row => row.slug)}::text[])` : [];
    const slugs = new Set(reserved.map(row => row.slug));
    const candidates = [];
    for (const game of selected) {
      if (slugs.has(game.slug)) continue;
      slugs.add(game.slug);
      candidates.push({ providerId: game.id, slug: game.slug, title: game.name, releaseDate: game.released, tba: game.tba });
    }
    const [saved] = await tx`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
      SELECT 'discovery:rawg:candidate-review:v1', jsonb_build_object('provider', 'rawg',
        'state', 'awaiting-identity-review', 'sourceFetchedAt', fetched_at, 'candidates', ${tx.json(candidates)}::jsonb), fetched_at, now()
      FROM public.gx_cache WHERE feed_key='discovery:rawg:upcoming:v1' AND payload=${tx.json(snapshot)}::jsonb
      ON CONFLICT(feed_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at
      WHERE public.gx_cache.fetched_at <= excluded.fetched_at RETURNING payload`;
    if (JSON.stringify(saved?.payload?.candidates?.map(row => row.providerId)) !== JSON.stringify(candidates.map(row => row.providerId))) {
      throw new Error('The reviewed proposal no longer matches its source snapshot');
    }
    return candidates.length;
  });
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
