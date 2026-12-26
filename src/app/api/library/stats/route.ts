/**
 * GET /api/library/stats — Get library statistics for current user
 */

import { jsonPrivateOk as jsonOk, jsonError } from "@/lib/api/response";
import { getAuthSupabase, getCurrentUser } from "@/lib/supabase/auth";
import { collectLibraryStats, libraryColumns } from "@/lib/services/library-statistics.mjs";
export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const supabase = await getAuthSupabase();
    const user = await getCurrentUser({ strict: true }, supabase);
    if (!user) return jsonError("Not authenticated", 401);
    const account = request.headers.get("x-verdict-account");
    if (account !== null && user.id !== account) return jsonError("Current account changed", 401);

    const stats = await collectLibraryStats(user.profileId, async (after: string | undefined, size: number) => {
      let query = supabase.from("user_games")
        .select(libraryColumns, { count: "exact" })
        .eq("user_id", user.profileId)
        .order("game_id", { ascending: true })
        .limit(size);
      if (after) query = query.gt("game_id", after);
      const { data, count, error } = await query;
      if (error) throw error;
      return { rows: data, count };
    });
    return jsonOk(stats);
  } catch (err) {
    const code=err && typeof err==='object' && 'code' in err && typeof err.code==='string'
      && /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(err.code) ? err.code : 'UNKNOWN';
    console.error("[API] /library/stats failed", {code});
    return jsonError("Library statistics are temporarily unavailable. Please retry.",503);
  }
}
