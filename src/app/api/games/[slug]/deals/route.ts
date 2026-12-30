import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import type { NextRequest } from 'next/server';
import { jsonPrivateOk, jsonNotFound, jsonError } from '@/lib/api/response';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import { reviewedGameMetadata } from '@/lib/utils/reviewed-game-metadata.mjs';
import { isPublicSafeGame } from '@/lib/utils/publicSafety';
import { readPCPrices } from '@/lib/services/pc-prices';

export async function GET(_request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  if (!/^[a-z0-9-]{1,100}$/i.test(slug)) return jsonNotFound('Game');
  try {
    const { getPublicSupabase } = await import('@/lib/supabase/public');
    const { data, error } = await getPublicSupabase().from('games')
      .select('id,slug,steam_app_id,rawg_id,igdb_id,is_free,monetization,title,tags,genres,description,is_adult,release_status,release_date')
      .eq('slug', slug).maybeSingle();
    if (error) return jsonError('Price lookup temporarily unavailable.', 503);
    if (!data || !isPublicSafeGame(data)) return jsonNotFound('Game');
    const game = { ...data, ...reviewedGameMetadata(data) };
    const app = game.steam_app_id;
    const available = app && !game.is_free && !isLegacySharedSteamListing(slug, app) &&
      !/^(delisted|cancelled|canceled|withdrawn)$/i.test(game.release_status ?? '');
    const prices = available ? await readPCPrices(game.title, app, game.release_date) : null;
    return jsonPrivateOk({ title: game.title, isFree: game.is_free, steamAppId: app,
      ...(prices ?? { offer: null, deals: [], priceCurrent: null, priceLowest: null, priceCurrency: null }) });
  } catch {
    return jsonError('Price lookup temporarily unavailable.', 503);
  }
}
