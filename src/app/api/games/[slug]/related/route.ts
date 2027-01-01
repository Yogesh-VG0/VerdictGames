import { editorialLists, relatives } from '@/lib/services/game-families';
import { distinctSimilar } from '@/lib/utils/game-families';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
import { NextRequest, NextResponse } from "next/server";
import { jsonBadRequest, jsonUnavailable, jsonNotFound } from "@/lib/api/response";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { loadRelatedGameTarget } from "@/lib/services/game-detail";
import { RelatedDependencyError, relatedFailureReason, type RelatedStage } from "@/lib/services/related-errors";
import {
  getRelatedGamesForGame,
  RELATED_GAMES_API_CACHE_CONTROL,
  RELATED_GAMES_REVALIDATE_SECONDS,
} from "@/lib/services/relatedGames";

export const revalidate = 300;
export const maxDuration = 15;

if (RELATED_GAMES_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Related games API revalidate must stay aligned with the shared related-games loader.");
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  const limits = request.nextUrl.searchParams.getAll("limit");
  if (limits.length > 1 || (limits.length === 1 && !/^(?:[1-9]|1[0-2])$/.test(limits[0]))) {
    return jsonBadRequest("Expected one limit between 1 and 12.");
  }
  const limit = Number(limits[0] ?? 4);

  // Preserve the original 4500 + 3500 ms end-to-end read ceiling. A fast
  // target lookup leaves more time for the bounded candidate query queue.
  const deadline = performance.now() + 8000;
  let stage: RelatedStage = "game-resolution";
  try {
    const target = await boundedHomepageRead(4500, () => loadRelatedGameTarget(slug));

    if (!target) {
      return jsonNotFound("Game");
    }

    stage = "candidate-lookup";
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw new DOMException("Related lookup expired", "TimeoutError");
    const panels = request.nextUrl.searchParams.get('include') === 'family';
    const [related, family, lists] = await Promise.all([
      boundedHomepageRead(remaining, () => panels ? getRelatedGamesForGame(target, limit, true) : getRelatedGamesForGame(target, limit)),
      panels ? boundedHomepageRead(remaining, () => relatives(target.id)).catch(() => null) : Promise.resolve([]),
      panels ? boundedHomepageRead(remaining, () => editorialLists(target.id)).catch(()=>[]) : Promise.resolve([]),
    ]);

    return NextResponse.json(
      { success: true, data: panels ? { lists, similar: distinctSimilar(target.slug, related, family ?? []).slice(0,limit), family:family ?? [], familyPending:family===null } : related },
      {
        status: 200,
        headers: {
          "Cache-Control": family===null ? "private, no-store" : RELATED_GAMES_API_CACHE_CONTROL,
          "X-Verdict-Canonical-Slug": target.slug,
        },
      }
    );
  } catch (err) {
    console.error("[Related games] Request failed", {
      stage, reason: relatedFailureReason(stage, err),
      ...(err instanceof RelatedDependencyError && err.selection
        ? { selection: err.selection, elapsedMs: err.elapsedMs } : {}),
    });
    return jsonUnavailable("Related games temporarily unavailable");
  }
}
