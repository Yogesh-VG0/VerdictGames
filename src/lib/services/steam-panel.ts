import type { Game } from '@/lib/types';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { reviewedSpelling } from '@/lib/utils/catalogue-spelling.mjs';

export function steamPanelApp(game?: Pick<Game, 'id' | 'slug' | 'steamAppId' | 'isPreview'> | null) {
  const app = game?.steamAppId;
  if (!game || game.isPreview || !app || !Number.isSafeInteger(app) || app < 1 ||
      isLegacySharedSteamListing(game.slug, app) ||
      reviewedSpelling({ id: game.id, slug: game.slug, steam_app_id: app })) return null;
  return app;
}

// A successful empty response can omit its AppID if the provider link was
// removed. Do not attribute it or another listing to the old detail snapshot.
export function matchingSteamPanel<T extends { steamAppId?: number | null }>(app: number | null, data: T): T {
  if (app === null || app !== data.steamAppId) throw Error('Steam listing changed. Refresh the game page.');
  return data;
}
