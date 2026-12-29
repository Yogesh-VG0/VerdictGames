import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';
/**
 * GET /api/games/[slug]/reviews
 *
 * Returns paginated reviews for a specific game.
 * Query params: sort (newest|helpful), page
 * 
 * Now includes vote_up_count, vote_down_count per review,
 * and user_vote_value for the current authenticated user.
 */

import { reviewedSpelling } from '@/lib/utils/catalogue-spelling.mjs';
import { isLegacySharedSteamListing } from '@/lib/utils/steam-identity.mjs';
import type { PlayerObservation } from '@/lib/services/game-detail-observations';
import { NextRequest } from "next/server";
import { jsonUnavailable, jsonPrivateOk as jsonOk, jsonNotFound } from "@/lib/api/response";
import { boundedHomepageRead, homepageSignal } from "@/lib/services/homepage-budget";
import { gameApiFailureReason } from "@/lib/services/game-api-errors";
import { getPublicSupabase } from "@/lib/supabase/public";
import { mapReviewRow } from "@/lib/db/mappers";
import { getAuthSupabase, getCurrentUser } from "@/lib/supabase/auth";
import { attachReviewVoteFields, getReviewVoteAggregates, getUserReviewVotes } from "@/lib/reviewVotes";
import type { PaginatedResponse, Review } from "@/lib/types";

const PAGE_SIZE = 12;
export const maxDuration = 15;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    return await boundedHomepageRead(5500, () => readReviews(request, params));
  } catch {
    return jsonUnavailable("Community reviews temporarily unavailable");
  }
}

async function readReviews(request: NextRequest, params: Promise<{ slug: string }>) {
  const { slug } = await params;
  const withdrawal = withdrawnCatalogueFallback('/game/' + slug);
  if (withdrawal) return withdrawal;
  const searchParams = request.nextUrl.searchParams;
  const sort = searchParams.get("sort") ?? "newest";
  const page = Math.min(100, Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1));
  const includeUserVotes = searchParams.get("public") !== "1";
  let stage = "game-resolution";

  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      return jsonUnavailable("Community reviews temporarily unavailable");
    }

    const authenticated = includeUserVotes ? await getAuthSupabase() : null;
    const supabase = authenticated ?? getPublicSupabase();

    const games = supabase.from("games");
    // An empty public page needs only this read. Keep the shared 5.5s deadline
    // across lookup, pagination and votes, even when the lookup is slow.
    const signal = homepageSignal(AbortSignal.timeout(includeUserVotes ? 2200 : 3500));
    const gameLookup = includeUserVotes
      ? games.select("id").eq("slug", slug).abortSignal(signal).maybeSingle()
          .then(({data, error}) => ({data: data && {id: data.id, activity: null}, error}))
      : games.select("id,slug,steam_app_id,current_players,players_updated_at,editorial_reviews(id),reviews(id)")
          .limit(1, { referencedTable: "reviews" })
          .eq("editorial_reviews.is_published", true)
          .limit(1, { referencedTable: "editorial_reviews" })
          .eq("slug", slug).abortSignal(signal).maybeSingle()
          .then(({data, error}) => ({data: data && {id: data.id, activity: data}, error}));
    const [{ data: gameData, error: gameError }, user] = await Promise.all([
      gameLookup,
      authenticated ? getCurrentUser({ strict: true }, authenticated) : null,
    ]);

    if (gameError) {
      signal.throwIfAborted();
      throw gameError;
    }

    if (!gameData) {
      return jsonNotFound("Game");
    }

    const gameId = gameData.id;

    // Build query
    let query = supabase
      .from("reviews")
      .select(
        `
        *,
        game:games!inner(slug, title, cover_image),
        profile:profiles!inner(username, display_name, avatar_url)
        `,
        { count: "exact" }
      )
      .eq("game_id", gameId);

    // Sort
    if (sort === "helpful") {
      query = query.order("helpful", { ascending: false });
    } else {
      query = query.order("created_at", { ascending: false });
    }

    // Pagination
    const start = (page - 1) * PAGE_SIZE;
    query = query.range(start, start + PAGE_SIZE - 1);

    stage = "review-page";
    // Only the anonymous client can use this left embed. A missing or
    // malformed embed is not evidence of absence. Preserve exact counts for
    // populated games even when the requested page is beyond the last one.
    const activity = gameData.activity;
    const empty = !includeUserVotes && activity?.slug === slug &&
      Array.isArray(activity.reviews) && activity.reviews.length === 0;
    const { data, error, count } = empty
      ? { data: [], error: null, count: 0 }
      : await query.abortSignal(homepageSignal(AbortSignal.timeout(3500)));

    if (error) throw error;

    const reviewIds = (data ?? []).map((r: Record<string, unknown>) => r.id as string);
    stage = "review-votes";
    const voteSignal = homepageSignal(AbortSignal.timeout(2200));
    const [voteCounts, userVotes] = await Promise.all([
      getReviewVoteAggregates(supabase, reviewIds, voteSignal),
      getUserReviewVotes(supabase, reviewIds, user?.profileId ?? null, voteSignal),
    ]);

    const reviews = (data ?? []).map((row: Record<string, unknown>) => {
      const enriched = attachReviewVoteFields(
        row as unknown as Parameters<typeof attachReviewVoteFields>[0],
        userVotes,
        voteCounts
      );

      return mapReviewRow(enriched as Parameters<typeof mapReviewRow>[0]);
    });

    const result: PaginatedResponse<Review> = {
      items: reviews,
      total: count ?? 0,
      page,
      pageSize: PAGE_SIZE,
      hasMore: start + PAGE_SIZE < (count ?? 0),
    };

    // A left embed preserves games with no published review. Return only an
    // explicit absence signal, never the embedded IDs or private vote data.
    const row = gameData.activity;
    const pageData = row?.slug === slug && Array.isArray(row.editorial_reviews) &&
      row.editorial_reviews.length === 0 ? { ...result, noPublishedEditorial: true } : result;
    if (!includeUserVotes && row && row.slug === slug &&
        row.steam_app_id && row.steam_app_id > 0 && !reviewedSpelling(row) &&
        !isLegacySharedSteamListing(slug, row.steam_app_id) &&
        row.current_players != null && Number.isSafeInteger(row.current_players) && row.current_players >= 0 &&
        row.players_updated_at && Date.parse(row.players_updated_at) <= Date.now()) {
      const observation: PlayerObservation = {
        id: gameId, slug, steamAppId: row.steam_app_id,
        currentPlayers: row.current_players, playersUpdatedAt: row.players_updated_at,
      };
      return jsonOk({ ...pageData, observation });
    }
    return jsonOk(pageData);
  } catch (err) {
    console.error("[Community reviews] Request failed", { stage, reason: gameApiFailureReason(err) });
    return jsonUnavailable("Community reviews temporarily unavailable");
  }
}
