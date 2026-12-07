import { NextRequest } from "next/server";
import { jsonOk, jsonUnavailable } from "@/lib/api/response";
import { requireAdmin } from "@/lib/admin";
import { getServerSupabase } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const supabase = getServerSupabase();
  const params = request.nextUrl.searchParams;
  const rawQ = params.get("q") ?? "";
  const q = rawQ.replace(/[%_(),.;'"\\|{}\[\]]/g, "").trim().slice(0, 200);
  const page = Math.max(1, parseInt(params.get("page") ?? "1", 10));
  const limit = 20;
  const offset = (page - 1) * limit;

  let query = supabase.from("profiles").select(
    "id, username, display_name, avatar_url, bio, role, joined_at, favorite_genres",
    { count: "exact" },
  );

  if (q) {
    query = query.or(`username.ilike.%${q}%,display_name.ilike.%${q}%`);
  }

  try {
    const { data: profiles, count, error: readError } = await query
      .order("joined_at", { ascending: false }).range(offset, offset + limit - 1);
    if (readError || !profiles || count === null) {
      return jsonUnavailable("User profiles are temporarily unavailable.");
    }

    const users = await Promise.all(profiles.map(async (profile) => {
      const [reviews, lists, library] = await Promise.all([
        supabase.from("reviews").select("id", { count: "exact", head: true }).eq("profile_id", profile.id),
        supabase.from("lists").select("id", { count: "exact", head: true }).eq("owner_id", profile.id),
        supabase.from("user_games").select("id", { count: "exact", head: true }).eq("user_id", profile.id),
      ]);
      if (reviews.error || lists.error || library.error
        || reviews.count === null || lists.count === null || library.count === null) {
        throw new Error("Profile counts are unavailable");
      }

      return {
        id: profile.id,
        username: profile.username,
        displayName: profile.display_name,
        avatar: profile.avatar_url,
        bio: profile.bio,
        role: profile.role,
        joinedAt: profile.joined_at,
        favoriteGenres: profile.favorite_genres,
        reviewCount: reviews.count,
        listCount: lists.count,
        libraryCount: library.count,
      };
    }));

    return jsonOk({ users, total: count, page, pageSize: limit });
  } catch {
    return jsonUnavailable("User profiles are temporarily unavailable.");
  }
}
