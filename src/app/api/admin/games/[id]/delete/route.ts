import { validId } from "@/lib/api/valid-id";
/**
 * DELETE /api/admin/games/[id]/delete
 *
 * Permanently deletes a game from the database.
 * Admin-only. Existing foreign keys cascade dependent records atomically.
 */

import { NextRequest } from "next/server";
import { jsonOk, jsonError, jsonPrivateOk, jsonUnavailable } from "@/lib/api/response";
import { requireAdmin } from "@/lib/admin";
import { getServerSupabase } from "@/lib/supabase/server";
import { writeAuditLog } from "@/lib/auditLog";
import { dispatchSourceGameMutation, sourceMutationSlug, sourceMutationUuid } from "@/lib/services/source-game-mutation";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, error: authErr } = await requireAdmin();
  if (authErr) return authErr;

  const { id } = await params;
  if (!validId(id)) return jsonError("Invalid ID", 400);
  if (process.env.CATALOGUE_SOURCE_MUTATION_GUARD === "1") {
    const commandId = request.headers.get("Idempotency-Key") ?? "";
    const expectedSlug = request.headers.get("X-Verdict-Expected-Slug") ?? "";
    const actorId = user?.profileId ?? "";
    if (!sourceMutationUuid.test(id) || !sourceMutationUuid.test(commandId) ||
        !sourceMutationSlug.test(expectedSlug) || !sourceMutationUuid.test(actorId)) {
      return jsonError("A valid game, expected slug and stable deletion command are required", 400);
    }
    const result = await dispatchSourceGameMutation({
      id: commandId, actorId, action: "delete", rows: [{ gameId: id, expectedSlug }],
    });
    if (result.status === 409) return jsonError("Deletion command was cancelled", 409);
    if (result.status !== 200) return jsonUnavailable("Catalogue mutation could not be confirmed");
    return jsonPrivateOk({ deleted: true, ...result.affected });
  }
  const supabase = getServerSupabase();

  // Commit the game and its cascading deletes in one statement.
  const { data: game, error: deleteErr } = await supabase
    .from("games")
    .delete()
    .eq("id", id)
    .select("id, slug, title")
    .maybeSingle();

  if (deleteErr) {
    return jsonError(`Failed to delete game: ${deleteErr.message}`, 500);
  }

  if (!game) {
    return jsonError("Game not found", 404);
  }

  await writeAuditLog({
    entity_type: "game",
    entity_id: id,
    action: "delete",
    field_changes: {
      title: { old: game.title, new: null },
      slug: { old: game.slug, new: null },
    },
    edited_by: user?.email ?? "unknown",
  });

  return jsonOk({ deleted: true, slug: game.slug, title: game.title });
}
