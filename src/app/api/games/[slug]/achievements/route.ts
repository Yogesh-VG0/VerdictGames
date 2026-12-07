/**
 * GET /api/games/[slug]/achievements
 *
 * Returns Steam achievement stats for a game — names, icons, and global unlock %.
 * Sources: ISteamUserStats/GetSchemaForGame + GetGlobalAchievementPercentagesForApp
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonNotFound, jsonError } from "@/lib/api/response";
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
      return jsonOk({ achievements: [], total: 0 });
    }

    const game = await loadPublicSteamGame(slug);
    if (!game) return jsonNotFound("Game");
    if (!game.steam_app_id) {
      return jsonOk({ title: game.title, achievements: [], total: 0, message: "No Steam App ID." });
    }

    const achievements = await getSteamAchievements(game.steam_app_id);

    // Parse limit from query
    const { searchParams } = new URL(request.url);
    const limit = Math.min(parseInt(searchParams.get("limit") ?? "20"), 100);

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
  } catch (err) {
    console.error(`[API] /games/${slug}/achievements error:`, err);
    return jsonError("Failed to fetch achievements.");
  }
}
