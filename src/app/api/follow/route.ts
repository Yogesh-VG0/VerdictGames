/**
 * POST /api/follow — Follow/unfollow a user
 */

import { NextRequest } from "next/server";
import { jsonPrivateOk as jsonOk, jsonError, jsonBadRequest, jsonUnavailable } from "@/lib/api/response";
import { getCurrentUser } from "@/lib/supabase/auth";
import { getServerSupabase } from "@/lib/supabase/server";

function validTarget(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
}

const changedAccount = () => jsonError("Account changed. Reload before continuing.", 409);

export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser({ strict: true });
    if (!user) return jsonError("Not authenticated", 401);
    if (request.headers.get("x-expected-profile-id") !== user.profileId) return changedAccount();
    const target = request.nextUrl.searchParams.get("target");
    if (!validTarget(target)) return jsonBadRequest("Invalid target");
    const { data, error } = await getServerSupabase().from("follows")
      .select("following_id").eq("follower_id", user.profileId).eq("following_id", target)
      .abortSignal(AbortSignal.timeout(5000)).maybeSingle();
    if (error) throw error;
    return jsonOk({ following: !!data });
  } catch {
    return jsonUnavailable("Follow status unavailable");
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUser({ strict: true });
    if (!user) return jsonError("Not authenticated", 401);
    const { targetProfileId, expectedProfileId, action } = await request.json();
    if (expectedProfileId !== user.profileId) return changedAccount();
    if (!validTarget(targetProfileId)) return jsonBadRequest("Invalid target");
    if (targetProfileId.toLowerCase() === user.profileId) return jsonBadRequest("Cannot follow yourself");
    if (action !== "follow" && action !== "unfollow") return jsonBadRequest("action must be 'follow' or 'unfollow'");

    const supabase = getServerSupabase();

    if (action === "follow") {
      const { error } = await supabase
        .from("follows")
        .upsert(
          { follower_id: user.profileId, following_id: targetProfileId },
          { onConflict: "follower_id,following_id" }
        );
      if (error) throw error;
      return jsonOk({ following: true });
    } else {
      const { error } = await supabase
        .from("follows")
        .delete()
        .eq("follower_id", user.profileId)
        .eq("following_id", targetProfileId);
      if (error) throw error;
      return jsonOk({ following: false });
    }
  } catch {
    return jsonUnavailable("Failed to update follow");
  }
}
