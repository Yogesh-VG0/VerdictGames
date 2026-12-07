import type { Game } from '@/lib/types';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { HOMEPAGE_REVALIDATE_SECONDS, readSharedActivityCandidates } from './homepage';

const MAX_OBSERVATION_AGE_MS = 8 * 60 * 60 * 1000;

export function usesSharedPlayerObservation(game: Game) {
  const appId = game.steamAppId ?? 0;
  return !game.isPreview && Number.isSafeInteger(appId) && appId > 0 &&
    ((game.currentPlayers ?? 0) >= 750 || (game.momentum ?? 0) >= 0.0391 ||
      game.trending || game.isTrendingManual) && !isLegacySharedSteamListing(game.slug, game.steamAppId);
}

export async function readSharedPlayerObservation(game: Game) {
  if (!usesSharedPlayerObservation(game)) return null;
  const now = Date.now();
  const incumbent = Date.parse(game.playersUpdatedAt ?? '');
  if (incumbent <= now && now - incumbent < HOMEPAGE_REVALIDATE_SECONDS * 1000) return null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Stop waiting on detail without cancelling a shared refresh used by Browse.
    const deadline = new Promise<null>(resolve => { timer = setTimeout(resolve, 650, null); });
    const rows = await Promise.race([readSharedActivityCandidates(), deadline]);
    if (!rows) return null;
    let latest = { observed: Number.isFinite(incumbent) && incumbent <= now ? incumbent : -Infinity, count: 0, timestamp: '' };
    for (const row of rows) {
      if (row.id !== game.id || row.slug !== game.slug || row.steam_app_id !== game.steamAppId || !isPublicSafeGame(row)) continue;
      const observed = Date.parse(row.players_updated_at ?? '');
      const count = row.current_players;
      if (observed > latest.observed && observed <= now && now - observed < MAX_OBSERVATION_AGE_MS &&
          count !== null && Number.isInteger(count) && count >= 0 && count <= 2_147_483_647) {
        latest = { observed, count, timestamp: row.players_updated_at! };
      }
    }
    return latest.timestamp ? { currentPlayers: latest.count, playersUpdatedAt: latest.timestamp } : null;
  } catch {
    // Activity is optional. Keep the timestamp and count from the detail read.
    return null;
  } finally {
    clearTimeout(timer);
  }
}
