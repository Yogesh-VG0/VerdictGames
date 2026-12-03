import { jsonBadRequest, jsonError, jsonNotFound, jsonPrivateOk } from "@/lib/api/response";
import { getAuthSupabase, getCurrentUser } from "@/lib/supabase/auth";

const reviewIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = await getAuthSupabase();
    const user = await getCurrentUser({}, supabase);
    if (!user) return jsonError("Not authenticated", 401);

    const { id } = await params;
    if (!reviewIdPattern.test(id)) return jsonBadRequest("Invalid review ID");

    const { data, error } = await supabase.from("reviews")
      .delete()
      .eq("id", id)
      .eq("profile_id", user.profileId)
      .select("id")
      .maybeSingle();

    if (error) throw error;
    if (!data) return jsonNotFound("Review");
    return jsonPrivateOk({ deleted: true });
  } catch {
    return jsonError("Failed to delete review");
  }
}
