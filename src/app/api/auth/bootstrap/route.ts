/**
 * POST /api/auth/bootstrap
 *
 * Ensures a `profiles` row exists for the authenticated Supabase user.
 * This is important for OAuth logins when DB triggers/migrations haven't been applied.
 */

import { jsonOk, jsonError } from "@/lib/api/response";
import { pickAvailableUsername } from "@/lib/auth/username";
import { getAuthSupabase } from "@/lib/supabase/auth";
import { getServerSupabase } from "@/lib/supabase/server";

export async function POST() {
  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return jsonError("Supabase not configured", 503);
    }

    const authSupabase = await getAuthSupabase();
    const { data: { user } } = await authSupabase.auth.getUser();
    if (!user) return jsonError("Not authenticated", 401);

    const service = getServerSupabase();

    // Check if profile exists. Prefer auth_id, but fall back to id if auth_id isn't available.
    const { data: existing, error: existingErr } = await service
      .from("profiles")
      .select("id")
      .eq("auth_id", user.id)
      .maybeSingle();

    if (existingErr) {
      const { data: existingById } = await service
        .from("profiles")
        .select("id")
        .eq("id", user.id)
        .maybeSingle();
      if (existingById) return jsonOk({ created: false });
    }

    if (existing) return jsonOk({ created: false });

    const preferred = user.user_metadata?.preferred_username;
    const preferredUsername = typeof preferred === "string" && preferred.trim()
      ? preferred
      : "player_" + user.id.replaceAll("-", "").slice(0, 12);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const profilesTable = service.from("profiles") as any;
    const finalUsername = await pickAvailableUsername(preferredUsername, async (candidate) => {
      const { data: existingUser } = await profilesTable
        .select("id")
        .eq("username", candidate)
        .maybeSingle();
      return Boolean(existingUser);
    });

    const rowBase = {
      username: finalUsername,
      display_name: finalUsername,
      avatar_url: (user.user_metadata?.avatar_url as string | undefined) ?? "",
      bio: "",
      favorite_genres: [],
    };

    // Try inserting with auth_id (new schema). If it fails, fall back to id=user.id (older schema).
    let insertErr: { message?: string } | null = null;
    {
      const { error } = await profilesTable.insert({ ...rowBase, auth_id: user.id });
      insertErr = error ?? null;
    }
    if (insertErr) {
      const { error } = await profilesTable.insert({ ...rowBase, id: user.id });
      insertErr = error ?? null;
    }

    if (insertErr) return jsonError("Profile setup temporarily unavailable.", 503);
    return jsonOk({ created: true });
  } catch {
    return jsonError("Profile setup temporarily unavailable.", 503);
  }
}

