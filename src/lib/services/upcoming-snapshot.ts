import { isSteamPortraitArtwork } from '@/lib/utils/artwork-policy.mjs';
import {renderingCachedHome, homepageSignal} from './homepage-budget';
import { getServerSupabase } from '@/lib/supabase/server';
import { getRawgUpcoming, type RawgListItem } from '@/lib/external/rawg';
import { isUpcomingSnapshot } from '@/lib/external/rawg-snapshot.mjs';
import { compactPublicCache } from './compact-public-cache';
import { coalesceCatalogueRead } from '@/lib/db/cached-catalogue';

export const UPCOMING_SNAPSHOT_KEY = 'discovery:rawg:upcoming:v1';
const SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const REFRESH_AFTER_MS = 8 * 60 * 60 * 1000;

/** Public requests only READ this service-only durable cache. The existing
 * discovery worker writes validated snapshots; no anonymous request writes. */
async function readPublishedUpcomingSnapshot() {
  let stored: { results: RawgListItem[]; fetchedAt: string; complete: boolean } | undefined;
  if (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const artKey = 'discovery:upcoming:art:v1';
      const { data: rows, error } = await getServerSupabase().from('gx_cache').select('feed_key,payload,fetched_at')
        .in('feed_key', [UPCOMING_SNAPSHOT_KEY, artKey]).abortSignal(homepageSignal(AbortSignal.timeout(renderingCachedHome() ? 4500 : 3000)));
      const data = rows?.find(r => r.feed_key === UPCOMING_SNAPSHOT_KEY);
      const art = rows?.find(r => r.feed_key === artKey)?.payload as Record<string, {name:string; released:string|null; cover?:string; app?:string; poster?:string; igdb?:number; status?:string;interest?:number;updated?:number;gain?:number}> | undefined;
      if (!error && data && isUpcomingSnapshot(data.payload) && Number.isFinite(Date.parse(data.fetched_at))) {
        stored = { results: data.payload.results.map((item:RawgListItem) => {
          const saved = art?.[item.id];
          if (!saved || saved.name !== item.name || saved.released !== item.released) return item;
          return { ...item,
            anticipation: {igdb:saved.igdb,status:saved.status, interest:saved.interest, updated:saved.updated, gain:saved.gain},
            savedCover: /^[a-z0-9]{2,24}$/i.test(saved.cover ?? '') ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${saved.cover}.jpg` : undefined,
            savedSteam: saved.poster && saved.app && isSteamPortraitArtwork(saved.poster,Number(saved.app)) ? saved.poster : undefined,
          };
        }), fetchedAt: data.fetched_at, complete: data.payload.complete === true && data.payload.count === data.payload.results.length };
        if (stored.complete) return stored;
      }
    } catch { /* Live provider or catalogue remain available. */ }
  }
  return stored;
}

const publishedSource = coalesceCatalogueRead(readPublishedUpcomingSnapshot);
const readCachedPublishedUpcomingSnapshot = compactPublicCache(async () => {
  const stored = await publishedSource();
  if (!stored?.complete) throw new Error('Published upcoming snapshot unavailable');
  return stored;
}, ['published-upcoming-v2'], { revalidate: 300, tags: ['public-explore'] });

// Home must never turn a missing scheduled feed into a live provider request.
export async function readPublishedOnly() {
  const current = renderingCachedHome() ? await publishedSource().catch(() => undefined) : undefined;
  const stored = current?.complete ? current : await readCachedPublishedUpcomingSnapshot();
  const age = Date.now() - Date.parse(stored.fetchedAt);
  if (!(age >= 0 && age <= SNAPSHOT_MAX_AGE_MS)) throw new Error('Published upcoming snapshot expired');
  return stored;
}

// Calendar needs the already published snapshot even when optional identity
// enrichment or a live RAWG refresh cannot finish within its response budget.
export async function readCalendarUpcomingSnapshot() {
  const stored = await readCachedPublishedUpcomingSnapshot().catch(() => undefined);
  const age = stored ? Date.now() - Date.parse(stored.fetchedAt) : Infinity;
  if (stored && age >= 0 && age <= SNAPSHOT_MAX_AGE_MS) return stored;
  if (process.env.NODE_ENV === 'production') throw new Error('Published calendar snapshot unavailable');
  return refreshUpcoming(stored);
}

const readLiveUpcoming = compactPublicCache(coalesceCatalogueRead(async () => {
  const live = await getRawgUpcoming(AbortSignal.timeout(2000));
  if (!isUpcomingSnapshot(live) || live.count !== live.results.length) throw new Error('Invalid upcoming response');
  return { results: live.results, fetchedAt: new Date().toISOString(), complete: true };
}), ['explore-live-upcoming-v1'], { revalidate: 1800, tags: ['public-explore'] });

export async function readUpcomingSnapshot() {
  const stored = await readCachedPublishedUpcomingSnapshot().catch(() => undefined);
  return refreshUpcoming(stored);
}

// Calendar has already attempted the same published read, including on a miss.
async function refreshUpcoming(stored: Awaited<ReturnType<typeof readCachedPublishedUpcomingSnapshot>> | undefined) {
  const age = stored ? Date.now() - Date.parse(stored.fetchedAt) : Infinity;
  if (process.env.NODE_ENV === 'production') {
    if (stored && age >= 0 && age <= SNAPSHOT_MAX_AGE_MS) return stored;
    throw new Error('Published upcoming snapshot unavailable');
  }
  if (stored && age >= 0 && age < REFRESH_AFTER_MS) return stored;
  try {
    const live = await readLiveUpcoming();
    if (Date.now() - Date.parse(live.fetchedAt) > SNAPSHOT_MAX_AGE_MS) throw new Error('Upcoming snapshot expired');
    return live;
  } catch (error) {
    // Retain the original timestamp so each surface can mark or omit expired data.
    if (stored && age >= 0) return stored;
    throw error;
  }
}
