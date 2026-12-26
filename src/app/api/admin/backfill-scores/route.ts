/** Admin-only legacy score backfill. Provider counts must come from stored evidence. */
import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin";
import { computeProviderVerdict, getVerdictLabel, observedScoreSource, validSteamReviewCounts } from "@/lib/utils/scoring";
import { isLegacySharedSteamListing } from "@/lib/utils/steam-identity.mjs";

export async function POST(request: Request) {
  // Require admin authentication
  const { error: authError } = await requireAdmin();
  if (authError) return authError;

  const supabase = getServerSupabase();

  // Support ?force=true to re-score ALL games (not just unscored)
  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "true";
  const CHUNK = 200; // stay well within Vercel's 10s timeout

  // Fetch a chunk of games — only unscored unless force=true
  let query = supabase
    .from("games")
    .select("id, slug, title, steam_app_id, updated_at, manual_score, score_source, review_count, igdb_rating, rawg_metacritic, rawg_rating, user_score, steam_positive_count, steam_total_count, release_date")
    .order("id")
    .limit(CHUNK);

  if (!force) {
    query = query.is("verdict_score", null);
  }

  const { data: games, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!games || games.length === 0) {
    // Count total to confirm all scored
    const { count } = await supabase
      .from("games")
      .select("id", { count: "exact", head: true });
    const { count: scored } = await supabase
      .from("games")
      .select("id", { count: "exact", head: true })
      .not("verdict_score", "is", null);
    return NextResponse.json({
      message: "All games scored!",
      updated: 0,
      remaining: 0,
      totalGames: count,
      totalScored: scored,
    });
  }

  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  // Compute scores for all games in this chunk
  const updatePromises: PromiseLike<void>[] = [];

  for (const game of games) {
    try {
      const steamPositiveCount = game.steam_positive_count ?? null;
      const steamTotalCount = game.steam_total_count ?? null;
      const steamProvenance = game.score_source === "steam" || game.user_score != null;
      const coherentSteam = game.steam_app_id != null && game.steam_app_id > 0 &&
        game.score_source === "steam" && game.review_count === steamTotalCount &&
        validSteamReviewCounts(steamPositiveCount, steamTotalCount) &&
        !isLegacySharedSteamListing(game.slug, game.steam_app_id);
      if (game.manual_score != null ||
          ((steamProvenance || steamTotalCount != null || steamPositiveCount != null) && !coherentSteam)) {
        // A valid numeric pair can still span two separate provider observations.
        skipped++;
        continue;
      }
      const computed = computeProviderVerdict({
        steamPositiveCount, steamTotalCount,
        rawgRating: game.rawg_rating, rawgCount: game.review_count,
        igdbRating: game.igdb_rating, metacritic: game.rawg_metacritic,
      });
      // This endpoint cannot acquire new provider evidence. Even a forced
      // recomputation must keep the source and denominator of the same sample.
      const source = observedScoreSource(computed, game.igdb_rating, game.rawg_metacritic);
      if (!source || source !== game.score_source || computed.reviewCount !== game.review_count) {
        skipped++;
        continue;
      }
      const releaseDate = game.release_date ?? null;
      const elapsed = releaseDate ? Date.now() - Date.parse(releaseDate) : NaN;
      const newLabel = getVerdictLabel(computed.verdictScore, computed.confidence,
        elapsed < 0, elapsed >= 0 && elapsed < 14 * 86400000 && computed.reviewCount < 20);
      const fields = {
        community_score: computed.communityScore,
        critic_score: computed.criticScore,
        critic_source_count: computed.criticSourceCount,
        confidence: computed.confidence,
        verdict_score: computed.verdictScore,
        score: computed.verdictScore,
        verdict_label: newLabel,
      };

      // Queue the update — run up to 10 in parallel
      updatePromises.push(
        supabase
          .from("games")
          .update(fields)
          .eq("id", game.id)
          .eq("updated_at", game.updated_at)
          .select("id")
          .maybeSingle()
          .then(({ data: updatedGame, error: updateError }) => {
            if (updateError) {
              errors.push(`${game.title}: ${updateError.message}`);
              skipped++;
            } else if (updatedGame?.id === game.id) {
              updated++;
            } else {
              skipped++;
            }
          })
      );

      // Flush every 10 to limit concurrency
      if (updatePromises.length >= 10) {
        await Promise.all(updatePromises);
        updatePromises.length = 0;
      }
    } catch (err) {
      errors.push(`${game.title}: ${err instanceof Error ? err.message : String(err)}`);
      skipped++;
    }
  }

  // Flush remaining
  if (updatePromises.length > 0) {
    await Promise.all(updatePromises);
  }

  // Count remaining unscored games
  const { count: remaining } = await supabase
    .from("games")
    .select("id", { count: "exact", head: true })
    .is("verdict_score", null);

  return NextResponse.json({
    message: remaining
      ? `Backfill chunk done: ${updated} updated. ${remaining} remaining — run again!`
      : `Backfill complete: ${updated} updated. All games scored!`,
    updated,
    skipped,
    remaining: remaining ?? 0,
    errors: errors.slice(0, 10),
  });
}
