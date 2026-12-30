import { visibleCatalogueGame } from '@/lib/catalogue-withdrawal-fallback';
import type { GameRow } from '@/lib/supabase/types';
import type { GXFreeGame } from '@/lib/types';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { isPrimaryDiscoveryGame } from '@/lib/utils/discovery';
import { hasUnreleasedStatus } from '@/lib/utils/release-status';
import { isLegacySharedSteamListing, hasDisputedSteamEdition } from '@/lib/utils/steam-identity.mjs';
import { reviewedGameMetadata, reviewedDelistedOffers, reviewedExpiredFreeIds, reviewedPaidIds } from '@/lib/utils/reviewed-game-metadata.mjs';

export type FreeCandidate = Pick<GameRow, 'id'|'slug'|'title'|'rawg_id'|'igdb_id'|'description'|'genres'|'tags'|
  'cover_image'|'platforms'|'steam_app_id'|'release_status'|'release_date'|'is_provisional'|'is_adult'|'is_free'|'monetization'|'price_current'|'steam_total_count'|'current_players'|'players_updated_at'>;

// Store-specific US listings checked 2026-12-30. These do not change the
// catalogue's classification for other stores. Fail closed on identity drift.
const official = [
  {slug:'rocket-league', title:'Rocket League', rawg:3272, igdb:11198, platforms:['PC'], store:'Epic Games', url:'https://store.epicgames.com/en-US/p/rocket-league'},
  {slug:'zenless-zone-zero', title:'Zenless Zone Zero', rawg:799266, igdb:200551, platforms:['PC'], store:'Epic Games', url:'https://store.epicgames.com/en-US/p/zenless-zone-zero-c7c151'},
  {slug:'league-of-legends', title:'League of Legends', rawg:23598, igdb:115, platforms:['PC'], store:'Riot', url:'https://www.leagueoflegends.com/en-us/'},
  {slug:'valorant', title:'Valorant', rawg:415171, igdb:126459, platforms:['PC','PlayStation 5','Xbox Series X|S'], store:'Riot', url:'https://playvalorant.com/en-us/platform-selection/'},
  {slug:'genshin-impact', title:'Genshin Impact', rawg:401805, igdb:119277, platforms:['iOS'], store:'App Store', url:'https://apps.apple.com/us/app/genshin-impact/id1517783697'},
];
export const officialSlugs = official.map(game => game.slug);
const excluded = new Set([...reviewedExpiredFreeIds,...reviewedPaidIds,...reviewedDelistedOffers.map(game=>game.id)]);

export function verifiedFreeGames(rows: FreeCandidate[], today: string) {
  const result: GXFreeGame[] = [];
  const urls = new Set<string>();
  const day = Date.parse(today);
  const since = day - 31 * 86400_000;
  for (const row of rows) {
    if (!visibleCatalogueGame(row) || !isPublicSafeGame(row) || !isPrimaryDiscoveryGame(row) || excluded.has(row.id)) continue;
    const game = { ...row, ...reviewedGameMetadata(row) };
    if (!game.release_date || game.release_date > today || hasUnreleasedStatus(game) || game.steamOfferRemoved ||
        [game.title,game.release_status,...(game.tags ?? []),...(game.genres ?? [])].some(text =>
          /\b(demo|trial|free weekend|playtest|open beta|closed|shutdown|discontinued|offline only trial|servers offline|sunset)\b/i.test((text ?? '').replace(/[-_]/g,' ')))) continue;
    const listing = official.find(item => item.slug === game.slug);
    if (listing && (listing.title !== game.title || listing.rawg !== game.rawg_id || listing.igdb !== game.igdb_id)) continue;
    const app = game.steam_app_id;
    // An old free flag alone can outlive a multiplayer server shutdown.
    const observed = Date.parse(game.players_updated_at ?? '');
    if (!listing && (!(Number(game.current_players) > 0 && observed >= since && observed < day + 86400_000) ||
      !app || !Number.isSafeInteger(app) || app <= 0 || game.is_provisional || game.price_current !== 0 ||
      !game.is_free || game.monetization !== 'Free' || !game.steam_total_count ||
      isLegacySharedSteamListing(game.slug,app) || hasDisputedSteamEdition(game.slug,app,game.id))) continue;
    const url = listing?.url ?? 'https://store.steampowered.com/app/' + app + '/';
    if (urls.has(url)) continue;
    urls.add(url);
    result.push({ id: game.id, title: game.title, cover: game.cover_image, gameSlug: game.slug,
      url, ctaLabel: 'Play on ' + (listing?.store ?? 'Steam'), genres: game.genres ?? [], platforms: listing?.platforms ?? game.platforms ?? [] });
  }
  return result;
}
