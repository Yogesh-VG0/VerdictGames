/**
 * GET /api/games/[slug]
 *
 * Returns a single game by slug, with related games.
 */

import { NextRequest, NextResponse } from "next/server";
import { jsonNotFound, jsonUnavailable, PRIVATE_RESPONSE_HEADERS } from "@/lib/api/response";
import { readLatestPlayerActivity, readPublicationProjection } from '@/lib/services/edge-prepared-browse';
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
  const rawgId = parseGameDetailRawgId(request.nextUrl.searchParams.get("rawgId"));

  try {
    const publication = readPublicationProjection(request.headers);
    const detail = await loadGameDetail({ slug, rawgId, publication });

    if (detail.status !== "ok") {
      return jsonNotFound("Game");
    }

    if (publication && !detail.publishedFields) return jsonUnavailable("Reserved detail projection is unavailable.");
    const activity = publication ? null : await readLatestPlayerActivity(detail.game);
    const cacheControl = detail.refreshableFields ? "s-maxage=60" : GAME_DETAIL_API_CACHE_CONTROL;
    return NextResponse.json(
      { success: true, data: activity ? { ...detail.game, ...activity } : detail.game },
      {
        status: 200,
        headers: {
          ...(activity || detail.publishedFields ? PRIVATE_RESPONSE_HEADERS : { "Cache-Control": cacheControl }),
          ...(publication && { "X-Verdict-Projection-Admission": "reserved" }),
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
