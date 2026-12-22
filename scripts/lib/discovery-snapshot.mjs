import { rawgFetchJson } from './rawg-client.mjs';
import { isUpcomingSnapshot } from '../../src/lib/external/rawg-snapshot.mjs';
import { collectRawgPages } from '../../src/lib/external/rawg-discovery.mjs';
import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';
import { isSoundtrackBundle, selectEssentialDiscoveryGames } from './essential-discovery.mjs';
import { isPublicRawgContentAllowed } from '../../src/lib/utils/public-safety.mjs';

const rankingEndpoint = 'https://api.rawg.io/api/games/lists/popular';
const rankingWorstCaseAttempts = 14;
const rankingKey = (type, year) => `discovery:rawg:${type}:${year}:v1`;
const upcomingWindowSize = 95;
const supplementalWindowSize = 24;
const proposalLimit = 12;

// Reuse the already validated feed. A title that launched between two
// snapshots still gets a chance to pass identity review, even with no ratings.
export function discoveryReleaseWindow(results, timestamp) {
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const start = new Date(timestamp - 29 * 86400000).toISOString().slice(0, 10);
  const upcoming = results.filter(row => row.tba || !row.released || row.released >= day);
  const recent = results.filter(row => !row.tba && row.released >= start && row.released < day);
  const rows = [];
  for (let i = 0; i < Math.max(upcoming.length, recent.length); i++) {
    if (upcoming[i]) rows.push(upcoming[i]);
    if (recent[i]) rows.push(recent[i]);
  }
  return rows;
}

// In the independent provider schedule, odd turns prefer IGDB and every
// fourth turn can serve Nintendo. The dedicated RAWG turn must traverse
// every window even when all other providers succeed and consume their slots.
export function discoveryReviewTurn(turn, independent) {
  return independent && turn % 4 === 2 ? Math.floor(turn / 4) : turn;
}

export function discoveryCandidateWindow(upcoming, supplemental, slot, prioritySlug) {
  const eligible = rows => rows.filter(row => /^[a-z0-9-]{1,100}$/.test(row.slug) &&
    !isSoundtrackBundle(row) && isPublicRawgContentAllowed(row));
  const supplementalRows = eligible(supplemental).slice(0, supplementalWindowSize).map(row => ({ ...row, supplemental: true }));
  // A Steam-chart referral carries an independent AppID requirement. Keep
  // that evidence when the same identity also appears in Upcoming.
  const referredIds = new Set(supplementalRows.map(row => row.id));
  const referredSlugs = new Set(supplementalRows.map(row => row.slug));
  const upcomingRows = eligible(upcoming).filter(row => !referredIds.has(row.id) && !referredSlugs.has(row.slug));
  const windowCount = Math.max(1, Math.ceil(upcomingRows.length / upcomingWindowSize));
  const windowIndex = slot % windowCount;
  const window = upcomingRows.slice(windowIndex * upcomingWindowSize, (windowIndex + 1) * upcomingWindowSize);
  const priority = supplementalRows.find(row => row.slug === prioritySlug) ?? upcomingRows.find(row => row.slug === prioritySlug);
  const rows = priority ? [priority] : [];
  for (let index = 0; index < Math.max(window.length, supplementalRows.length); index++) {
    if (window[index]) rows.push(window[index]);
    if (supplementalRows[index]) rows.push(supplementalRows[index]);
  }
  return { rows, windowIndex, windowCount, qualificationTurn: Math.floor(slot / windowCount) };
}

// An upsert alone does not show which payload subsequent readers will see.
// Read back the committed row separately, without logging provider content.
export async function upcomingReceipt(sql, result, written) {
  if (!result?.complete || !isUpcomingSnapshot(result) || !/^\d{13}$/.test(written)) {
    throw new Error('Invalid upcoming snapshot write receipt');
  }
  const rows = await sql`SELECT floor(extract(epoch from fetched_at)*1000)::bigint::text as observed,
    encode(sha256(convert_to(payload::text,'UTF8')),'hex') as digest,
    jsonb_array_length(payload->'results') as rows
    FROM public.gx_cache WHERE feed_key='discovery:rawg:upcoming:v1'
      AND payload=${sql.json(result)}::jsonb
      AND fetched_at BETWEEN statement_timestamp() - interval '5 minutes' AND statement_timestamp()`;
  const row = rows[0];
  if (rows.length !== 1 || row.observed !== written || row.rows !== result.results.length ||
      !/^[a-f0-9]{64}$/.test(row.digest)) {
    throw new Error('Upcoming snapshot readback failed');
  }
  return { fetchedAt: new Date(Number(written)).toISOString(), rows: row.rows, payloadSha256: row.digest,
    sourceExpiresAt: new Date(Number(written) + 12 * 3600000).toISOString() };
}

export async function refreshDiscoverySnapshot(sql, onSnapshot, onReceipt) {
  const now = new Date();
  const end = new Date(now); end.setUTCFullYear(end.getUTCFullYear() + 3);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const result = await collectRawgPages(page => rawgFetchJson('/games', { timeoutMs: 8000, attempts: 2,
    params: { dates: `${start.toISOString().slice(0,10)},${end.toISOString().slice(0,10)}`, ordering: '-added', page_size: 40, page, exclude_additions: true } }),1000);
  if (!result.complete) throw new Error('Upcoming snapshot exceeds read budget');
  if (!isUpcomingSnapshot(result)) throw new Error('Invalid upcoming snapshot; previous value preserved');
  // Store the validated public feed used by Upcoming.
  const [saved] = await sql`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
    VALUES ('discovery:rawg:upcoming:v1',${sql.json(result)},now(),now())
    ON CONFLICT(feed_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at
    RETURNING floor(extract(epoch from fetched_at)*1000)::bigint::text as observed`;
  const receipt = await upcomingReceipt(sql, result, saved?.observed);
  if (onReceipt) await onReceipt(receipt);
  if (onSnapshot) await onSnapshot(result);
  return result.results.length;
}

/** Prepare discovery evidence for the service-only scheduler receipt. Canonical
 * identity, alias ownership and visibility must be checked before publication. */
export async function prepareCatalogueDiscovery(sql, snapshot, supplemental = [], { slot, prioritySlug, independent } = {}) {
  if (!isUpcomingSnapshot(snapshot) || !snapshot.complete || snapshot.count !== snapshot.results.length) {
    throw new Error('Discovery candidates require a complete source snapshot');
  }
  const scheduledAt = Date.parse(slot);
  const timestamp = Number.isFinite(scheduledAt) ? scheduledAt : Date.now();
  const turn = Math.floor(timestamp / (6 * 60 * 60_000));
  const releases = discoveryReleaseWindow(snapshot.results, timestamp);
  const { rows, windowIndex, windowCount, qualificationTurn } = discoveryCandidateWindow(releases, supplemental, discoveryReviewTurn(turn, independent), prioritySlug);
  return sql.begin('read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1500ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const selected = await selectEssentialDiscoveryGames(tx, rows, upcomingWindowSize + supplementalWindowSize + 1);
    const selectedSlugs = selected.map(row => row.slug);
    const reserved = selected.length ? await tx`
      SELECT slug FROM public.games WHERE slug=ANY(${selectedSlugs}::text[])
      UNION
      SELECT slug FROM catalogue_mutation.slug_owner WHERE slug=ANY(${selectedSlugs}::text[])
    ` : [];
    const slugs = new Set(reserved.map(row => row.slug));
    const candidates = [];
    for (const game of selected) {
      if (slugs.has(game.slug)) continue;
      slugs.add(game.slug);
      candidates.push({ providerId: game.id, slug: game.slug, title: game.name, releaseDate: game.released, tba: game.tba,
        ...(game.supplemental && { supplemental: true }),
        ...(game.expectedSteamId && { expectedSteamId: game.expectedSteamId }) });
    }
    const [source] = await tx`SELECT fetched_at AS source_fetched_at FROM public.gx_cache
      WHERE feed_key='discovery:rawg:upcoming:v1' AND payload=${tx.json(snapshot)}::jsonb`;
    if (!source?.source_fetched_at) {
      throw new Error('The reviewed proposal no longer matches its source snapshot');
    }
    const first = candidates.length ? qualificationTurn % candidates.length : 0;
    const rotated = [...candidates.slice(first), ...candidates.slice(0, first)];
    const priority = candidates.find(candidate => candidate.slug === prioritySlug);
    if (priority && !rotated.slice(0, proposalLimit).includes(priority)) {
      rotated.unshift(priority);
    }
    return { provider: 'rawg', state: 'awaiting-identity-review', sourceFetchedAt: source.source_fetched_at,
      candidates: rotated.slice(0, proposalLimit), windowIndex, windowCount, qualificationTurn };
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
  // A 20-call shared slot can have only seven requests left after Upcoming.
  // Prefer the oldest overdue cohort so a busy slot cannot starve prior years.
  const due = ([type,y]) => {
    const at=last.get(rankingKey(type,y));
    return Number.isFinite(at) && at<=now ? at+(y===0 || y===year ? 4 : 24)*3600000 : 0;
  };
  if (dueOnly) definitions.sort((a,b)=>due(a)-due(b));
  for(const [type,releaseYear] of definitions) {
    const key = rankingKey(type, releaseYear);
    if (dueOnly && due([type,releaseYear])>now) continue;
    const attempts=!dueOnly || hasOptionalMaintenanceFetchCapacity(rankingEndpoint, rankingWorstCaseAttempts) ? 2 : 1;
    const cohort={type,year:releaseYear};
    if (attempts===1 && !hasOptionalMaintenanceFetchCapacity(rankingEndpoint,7)) {
      results.push({...cohort,ok:false,reason:'provider-budget'});
      continue;
    }
    let payload;
    try {
      payload=await collectRawgPages(page=>rawgFetchJson(`/games/lists/${type==='all-time'?'popular':'greatest'}`,{
        timeoutMs:8000,attempts,params:{discover:true,page,page_size:40,...(releaseYear?{year:releaseYear,ordering:'-added'}:{})},
      }),250);
      // Count the original provider cohort here. Visibility and platform
      // filters are applied later and can legitimately yield fewer results.
      if(!payload.complete || !isUpcomingSnapshot(payload) || payload.count!==payload.results.length ||
          (type==='all-time' && payload.count!==250)) throw new Error('Invalid community snapshot');
    } catch {
      results.push({...cohort,ok:false,reason:'provider-incomplete'});
      continue;
    }
    // Never classify database faults as provider deferrals. The receipt must
    // match the committed cache row, including the full ordered provider body.
    const [written]=await sql`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
      VALUES (${key},${sql.json(payload)},now(),now()) ON CONFLICT(feed_key)
      DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at
      RETURNING floor(extract(epoch from fetched_at)*1000)::bigint::text AS observed`;
    const rows=await sql`SELECT floor(extract(epoch from fetched_at)*1000)::bigint::text AS observed,
      encode(sha256(convert_to(payload::text,'UTF8')),'hex') AS digest,
      jsonb_array_length(payload->'results') AS rows
      FROM public.gx_cache WHERE feed_key=${key} AND payload=${sql.json(payload)}::jsonb
      AND fetched_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp()`;
    const row=rows[0];
    if (!/^\d{13}$/.test(written?.observed) || rows.length!==1 || row.observed!==written.observed ||
        row.rows!==payload.count || !/^[a-f0-9]{64}$/.test(row.digest)) throw Error('Community snapshot readback failed');
    results.push({...cohort,rows:row.rows,ok:true,fetchedAt:new Date(Number(row.observed)).toISOString(),payloadSha256:row.digest});
  }
  return results;
}
