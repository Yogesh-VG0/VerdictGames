import { visibleCatalogueGame } from "@/lib/catalogue-withdrawal-fallback";
/**
 * GET /api/profile/[username]
 *
 * Returns a user profile with stats, counts, and recent activity.
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { mapProfileRow } from "@/lib/db/mappers";
import type { ProfileRow } from "@/lib/supabase/types";
import { getPublicSupabase } from "@/lib/supabase/public";
import { getServerSupabase } from "@/lib/supabase/server";
import { PUBLIC_PROFILE_COLUMNS } from "@/lib/db/columns";
export const maxDuration = 30;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ username: string }> }
) {
  const { username } = await params;

  if (!/^[a-zA-Z0-9_-]{1,50}$/.test(username)) return jsonNotFound("Profile");
  const unavailable = () => jsonUnavailable("Profile is temporarily unavailable.");
  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      return unavailable();
    }

    const supabase = getPublicSupabase();
    const deadline = AbortSignal.timeout(10_000);

    const { data: profile, error } = await supabase
      .from("profiles")
      .select(PUBLIC_PROFILE_COLUMNS)
      .eq("username", username)
      .abortSignal(deadline)
      .maybeSingle() as { data: ProfileRow | null; error: unknown };

    if (error) throw error;

    if (!profile) {
      return jsonNotFound("Profile");
    }

    // Run ALL queries in parallel — counts + recent activity in one batch
    // Public activity intentionally includes status/rating but never notes,
    // play time, private dates, auth IDs, or roles. Raw library RLS is owner-only.
    const activity = getServerSupabase();
    const [reviewRes, listsRes, libraryRes, followerRes, followingRes, recentReviewsRes, recentLibraryRes] = await Promise.all([
      supabase.from("reviews").select("id", { count: "exact", head: true }).eq("profile_id", profile.id).abortSignal(deadline),
      supabase.from("lists").select("id", { count: "exact", head: true }).eq("owner_id", profile.id).eq("is_public", true).abortSignal(deadline),
      activity.from("user_games").select("id", { count: "exact", head: true }).eq("user_id", profile.id).abortSignal(deadline),
      supabase.from("follows").select("id", { count: "exact", head: true }).eq("following_id", profile.id).abortSignal(deadline),
      supabase.from("follows").select("id", { count: "exact", head: true }).eq("follower_id", profile.id).abortSignal(deadline),
      supabase.from("reviews").select("id, rating, created_at, game:games!inner(slug, title)").eq("profile_id", profile.id).order("created_at", { ascending: false }).limit(10).abortSignal(deadline),
      activity.from("user_games").select("id, status, personal_rating, created_at, game:games!inner(slug, title)").eq("user_id", profile.id).order("created_at", { ascending: false }).limit(10).abortSignal(deadline),
    ]);

    const counts = [reviewRes, listsRes, libraryRes, followerRes, followingRes];
    if (counts.some(result => result.error || result.count == null) ||
        recentReviewsRes.error || recentLibraryRes.error ||
        !Array.isArray(recentReviewsRes.data) || !Array.isArray(recentLibraryRes.data)) return unavailable();

    const reviewCount = reviewRes.count ?? 0;
    const listsCount = listsRes.count ?? 0;
    const libraryCount = libraryRes.count ?? 0;
    const followerCount = followerRes.count ?? 0;
    const followingCount = followingRes.count ?? 0;

    // Build recent activity from reviews + library events
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const recentActivity: any[] = [];

    if (recentReviewsRes.data) {
      for (const r of recentReviewsRes.data) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const game = r.game as any;
        if (!visibleCatalogueGame(game)) continue;
        recentActivity.push({
          id: `review-${r.id}`,
          type: "review",
          gameSlug: game?.slug ?? "",
          gameTitle: game?.title ?? "",
          rating: r.rating,
          createdAt: r.created_at,
        });
      }
    }

    if (recentLibraryRes.data) {
      for (const ug of recentLibraryRes.data) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const game = ug.game as any;
        if (!visibleCatalogueGame(game)) continue;
        recentActivity.push({
          id: `library-${ug.id}`,
          type: ug.personal_rating != null ? "rating" : "library",
          gameSlug: game?.slug ?? "",
          gameTitle: game?.title ?? "",
          rating: ug.personal_rating ?? undefined,
          createdAt: ug.created_at,
        });
      }
    }

    // Sort merged activity by date, take most recent 15
    recentActivity.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const trimmedActivity = recentActivity.slice(0, 15);

    const user = mapProfileRow(profile, {
      gamesReviewed: reviewCount,
      listsCreated: listsCount,
      libraryCount,
      followerCount,
      followingCount,
    });

    // Override the hardcoded empty array with real activity
    user.recentActivity = trimmedActivity;

    return jsonOk(user);
  } catch {
    return unavailable();
  }
}
