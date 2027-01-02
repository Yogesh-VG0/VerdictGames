import {panelSnapshot} from '@/lib/services/panel-snapshot';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
/**
 * GET /api/games/[slug]/system-requirements
 *
 * Returns parsed system requirements from Steam's appdetails API.
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonUnavailable } from "@/lib/api/response";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { loadPublicSteamGame } from "@/lib/services/public-steam-game";
import { gameApiFailureReason } from "@/lib/services/game-api-errors";

export const maxDuration = 10;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  let stage = "game-resolution";

  try {
    return await boundedHomepageRead(5000, async () => {
      const game = await loadPublicSteamGame(slug);
      if (!game?.steam_app_id) return jsonOk({ requirements: null });
      stage = "steam-app-details";
      const appId = game.steam_app_id;
      const {requirements,observedAt,source} = await panelSnapshot(game.id,slug,appId);
      return jsonOk({
        title: game.title,
        steamAppId: game.steam_app_id, observedAt, source,
        requirements,
      });
    });
  } catch (err) {
    console.error("[System requirements] Request failed", { stage, reason: gameApiFailureReason(err) });
    return jsonUnavailable("System requirements temporarily unavailable");
  }
}
