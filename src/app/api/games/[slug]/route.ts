import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
﻿/**
 * GET /api/games/[slug]
 *
 * Returns a single game by slug, with related games.
 */

import { NextRequest, NextResponse } from "next/server";
import { jsonNotFound, jsonUnavailable, PRIVATE_RESPONSE_HEADERS } from "@/lib/api/response";
import { readPublicationProjection } from '@/lib/services/edge-prepared-browse';
import { readSharedPlayerObservation, usesSharedPlayerObservation } from '@/lib/services/public-player-observation';
import {
  GAME_DETAIL_API_CACHE_CONTROL,
  GAME_DETAIL_REVALIDATE_SECONDS,
  loadGameDetail,
  parseGameDetailRawgId,
} from "@/lib/services/game-detail";

export const revalidate = 3600;
export const maxDuration = 30;

if (GAME_DETAIL_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Game detail API revalidate must stay aligned with the shared game detail loader.");
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  const rawgId = parseGameDetailRawgId(request.nextUrl.searchParams.get("rawgId"));

  try {
    const publication = readPublicationProjection(request.headers);
    const started = performance.now();
    const detail = await loadGameDetail({ slug, rawgId, publication });
    const catalogue = performance.now();

    if (detail.status !== "ok") {
      return jsonNotFound("Game");
    }

    if (publication && !detail.publishedFields) return jsonUnavailable("Reserved detail projection is unavailable.");
    const { edgeActivity } = detail;
    const game = edgeActivity ? { ...detail.game, ...edgeActivity } : detail.game;
    const sharedActivity = publication ? null : await readSharedPlayerObservation(game);
    const timing = `catalogue;dur=${(catalogue - started).toFixed(1)}, edge_activity;dur=${(detail.edgeActivityMs ?? 0).toFixed(1)}, shared_activity;dur=${(performance.now() - catalogue).toFixed(1)}`;
    const cacheControl = detail.refreshableFields || usesSharedPlayerObservation(game)
      ? "s-maxage=60" : GAME_DETAIL_API_CACHE_CONTROL;
    return NextResponse.json(
      { success: true, data: sharedActivity ? { ...game, ...sharedActivity } : game },
      {
        status: 200,
        headers: {
          ...(edgeActivity || detail.publishedFields ? PRIVATE_RESPONSE_HEADERS : { "Cache-Control": cacheControl }),
          ...(publication && { "X-Verdict-Projection-Admission": "reserved" }),
          "Server-Timing": timing,
          "X-Verdict-Requested-Slug": detail.requestedSlug,
          "X-Verdict-Canonical-Slug": detail.canonicalSlug,
          "X-Verdict-Resolved-Via": detail.resolvedVia,
        },
      }
    );
  } catch (err) {
    console.error(`[API] /games/${slug} error:`, err);
    return jsonUnavailable('Game data is temporarily unavailable', 'game-detail-unavailable');
  }
}
