import { unstable_cache } from 'next/cache';
import type { SteamReviewsData } from '@/lib/api';
import { getPublicSupabase } from '@/lib/supabase/public';
import { homepageSignal } from './homepage-budget';
import { loadPublicSteamGame } from './public-steam-game';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';

const CACHE_TTL_MS = 72 * 60 * 60 * 1000;

// Public rendering is read-only. A bounded GitHub job owns upstream fetching
// and atomic cache replacement, so crawlers cannot trigger provider work.
const readCachedSteamReviews = unstable_cache(async (gameId: string, appId: number) => {
  const { data, error } = await getPublicSupabase().from('steam_reviews')
    .select('id, steam_app_id, recommendation_id, voted_up, review_text, playtime_at_review, playtime_forever, author_steam_id, authored_at, votes_up, votes_funny, weighted_vote_score, steam_purchase, fetched_at')
    .eq('game_id', gameId).eq('steam_app_id', appId).eq('language', 'english')
    .order('weighted_vote_score', { ascending: false }).order('votes_up', { ascending: false }).order('id').limit(21)
    .abortSignal(homepageSignal(AbortSignal.timeout(4000)));
  if (error) throw error;
  return (data ?? []).filter(row => row.steam_app_id === appId);
}, ['steam-review-snapshots-v5'], { revalidate: 900 });

export async function loadSteamReviews(slug: string, limit = 3): Promise<SteamReviewsData> {
  const empty: SteamReviewsData = {
    reviews: [], total: null, steamAppId: null, source: 'empty',
    cache: { fetchedAt: null, ageMs: null, ttlMs: CACHE_TTL_MS, isStale: true },
  };
  const game = await loadPublicSteamGame(slug);
  if (!game?.steam_app_id || isLegacySharedSteamListing(slug, game.steam_app_id)) return empty;
  const rows = await readCachedSteamReviews(game.id, game.steam_app_id);
  const total = game.steam_total_count;
  // The freshest excerpt cannot vouch for an older or undated one.
  const now = Date.now();
  const times = rows.map(row => Date.parse(row.fetched_at));
  const oldest = times.length && times.every(t => Number.isFinite(t) && t <= now) ? Math.min(...times) : null;
  const fetchedAt = oldest === null ? null : new Date(oldest).toISOString();
  const ageMs = oldest === null ? null : now - oldest;
  const count = Number.isFinite(limit) ? Math.min(21, Math.max(1, Math.trunc(limit))) : 3;
  const stale = ageMs === null || ageMs >= CACHE_TTL_MS;
  return {
    reviews: rows.slice(0, count).map(row => ({
      id: row.id, recommendationId: row.recommendation_id, votedUp: row.voted_up,
      reviewText: row.review_text, playtimeAtReview: row.playtime_at_review,
      playtimeForever: row.playtime_forever, authorSteamId: row.author_steam_id,
      authoredAt: row.authored_at, votesUp: row.votes_up, votesFunny: row.votes_funny,
      weightedVoteScore: row.weighted_vote_score, steamPurchase: row.steam_purchase,
    })),
    total: total != null && Number.isSafeInteger(total) && total >= rows.length ? total : null,
    steamAppId: game.steam_app_id,
    gameTitle: game.title, coverImage: game.header_image || game.cover_image,
    source: rows.length ? (stale ? 'stale-cache' : 'cache') : 'empty',
    cache: { fetchedAt, ageMs, ttlMs: CACHE_TTL_MS, isStale: stale },
  };
}
