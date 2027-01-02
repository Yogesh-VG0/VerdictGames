import {panelSnapshot} from '@/lib/services/panel-snapshot';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
/**
 * GET /api/games/[slug]/achievements
 *
 * Returns Steam achievement stats for a game — names, icons, and global unlock %.
 * Sources: ISteamUserStats/GetSchemaForGame + GetGlobalAchievementPercentagesForApp
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { loadPublicSteamGame } from "@/lib/services/public-steam-game";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;

  try {
    if (!hasPublicSupabaseEnv()) {
      return jsonUnavailable("Game data temporarily unavailable.");
    }

    const game = await loadPublicSteamGame(slug);
    if (!game) return jsonNotFound("Game");
    if (!game.steam_app_id) {
      return jsonOk({ title: game.title, achievements: [], total: null, message: "No Steam App ID." });
    }

    // Parse limit from query
    const { searchParams } = new URL(request.url);
    const count = Number(searchParams.get("limit") ?? 20);
    const limit = Number.isSafeInteger(count) ? Math.max(1, Math.min(count, 100)) : 20;

    const appId = game.steam_app_id;
    const {achievements:saved,observedAt,source} = await panelSnapshot(game.id,slug,appId);
    if (!saved) return jsonUnavailable("Achievements temporarily unavailable.");
    const {total, achievements} = saved;
    return jsonOk({
      title: game.title,
      steamAppId: game.steam_app_id, observedAt, source,
      total,
      achievements: achievements.slice(0,limit).map((a) => ({
        name: a.displayName,
        description: a.description ?? null,
        icon: a.icon,
        iconGray: a.icongray,
        globalUnlockPercent: a.percent,
      })),
    });
  } catch {
    return jsonUnavailable("Achievements temporarily unavailable.");
  }
}
