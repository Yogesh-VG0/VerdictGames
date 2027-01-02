import { getSteamNews } from '@/lib/external/steam';
import { createBudgetedPublicRead } from '@/lib/services/homepage-budget';
import {panelSnapshot,savedPanelsEnabled} from '@/lib/services/panel-snapshot';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
/**
 * GET /api/games/[slug]/news
 *
 * Returns latest Steam news/patch notes for a game.
 * Source: ISteamNews/GetNewsForApp
 */

import { NextRequest } from "next/server";
import { jsonBadRequest, jsonOk, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { isGamePageNews } from "@/lib/utils/news-relevance";
import { gameApiFailureReason } from "@/lib/services/game-api-errors";
import { loadPublicSteamGame } from "@/lib/services/public-steam-game";


const readNews = createBudgetedPublicRead<Awaited<ReturnType<typeof getSteamNews>>>();

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  const count = Number(request.nextUrl.searchParams.get("count") ?? "5");
  if (!Number.isSafeInteger(count) || count < 1) return jsonBadRequest("Invalid news item count.");

  let stage = "game-resolution";
  try {
    const game = await loadPublicSteamGame(slug);
    if (!game) return jsonNotFound("Game");
    if (!game.steam_app_id) {
      return jsonOk({ title: game.title, news: [], message: "No Steam App ID — news not available." });
    }

    // Read one full page so filtered regional posts don't leave a short panel.
    stage = "steam-news";
    const appId = game.steam_app_id;
    const snapshot = savedPanelsEnabled() ? await panelSnapshot(game.id,slug,appId) : null;
    const newsItems = (snapshot ? snapshot.news : await readNews(String(appId), () => getSteamNews(appId,20,600)))
      .filter(isGamePageNews).slice(0, count);

    const news = newsItems.map((item) => ({
      id: item.gid,
      title: item.title,
      url: item.url,
      author: item.author,
      contents: item.contents,
      feedLabel: item.feedlabel,
      date: new Date(item.date * 1000).toISOString(),
      tags: item.tags ?? [],
    }));

    return jsonOk({
      title: game.title,
      steamAppId: game.steam_app_id, ...(snapshot && {observedAt:snapshot.observedAt,source:snapshot.source}),
      news,
    });
  } catch (err) {
    console.error("[API] Game news unavailable", { stage, reason: gameApiFailureReason(err) });
    return jsonUnavailable("Game news temporarily unavailable.");
  }
}
