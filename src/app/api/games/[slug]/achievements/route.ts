/**
 * GET /api/games/[slug]/achievements
 *
 * Returns Steam achievement stats for a game — names, icons, and global unlock %.
 * Sources: ISteamUserStats/GetSchemaForGame + GetGlobalAchievementPercentagesForApp
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { getSteamAchievements } from "@/lib/external/steam";
import { hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { loadPublicSteamGame } from "@/lib/services/public-steam-game";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;

  try {
    if (!hasPublicSupabaseEnv()) {
      return jsonUnavailable("Game data temporarily unavailable.");
    }

    const game = await loadPublicSteamGame(slug);
    if (!game) return jsonNotFound("Game");
    if (!game.steam_app_id) {
      return jsonOk({ title: game.title, achievements: [], total: 0, message: "No Steam App ID." });
    }

    const achievements = await getSteamAchievements(game.steam_app_id);

    // Parse limit from query
    const { searchParams } = new URL(request.url);
    const count = Number(searchParams.get("limit") ?? 20);
    const limit = Number.isSafeInteger(count) ? Math.max(1, Math.min(count, 100)) : 20;

    return jsonOk({
      title: game.title,
      steamAppId: game.steam_app_id,
      total: achievements.length,
      achievements: achievements.slice(0, limit).map((a) => ({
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
