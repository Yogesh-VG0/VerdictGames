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

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, error: authErr } = await requireAdmin();
  if (authErr) return authErr;

  const { id } = await params;
  if (process.env.CATALOGUE_SOURCE_MUTATION_GUARD === "1") {
    const commandId = request.headers.get("Idempotency-Key") ?? "";
    const expectedSlug = request.headers.get("X-Verdict-Expected-Slug") ?? "";
    const actorId = user?.profileId ?? "";
    if (!uuid.test(id) || !uuid.test(commandId) || !slug.test(expectedSlug) || !uuid.test(actorId)) {
      return jsonError("A valid game, expected slug and stable deletion command are required", 400);
    }
    const proof = process.env.CATALOGUE_SOURCE_MUTATION_PROOF ?? "";
    const configured = process.env.CATALOGUE_SOURCE_MUTATION_ORIGIN;
    try {
      const origin = new URL(configured ?? "");
      if (origin.protocol !== "https:" || origin.origin !== configured || !/^[a-f0-9]{64}$/.test(proof)) {
        return jsonUnavailable("Catalogue mutation service temporarily unavailable");
      }
      const result = await fetch(new URL("/internal/source/game-mutation", origin), {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
        headers: { Authorization: "Bearer " + proof, "Content-Type": "application/json" },
        body: JSON.stringify({ id: commandId, actorId, action: "delete", rows: [{ gameId: id, expectedSlug }] }),
      });
      if (!result.ok) {
        await result.body?.cancel();
        if (result.status === 409) return jsonError("Deletion command was cancelled", 409);
        return jsonUnavailable("Catalogue mutation could not be confirmed");
      }
      const receipt = await result.json();
      const affected = receipt?.affected;
      if (receipt?.success !== true || receipt.commandId !== commandId || receipt.publicationPending !== true ||
          affected?.length !== 1 || affected[0]?.id !== id ||
          affected[0]?.slug !== expectedSlug || typeof affected[0]?.title !== "string") {
        return jsonUnavailable("Catalogue mutation could not be confirmed");
      }
      // The command history is the audit trail for guarded writes, including retries.
      return jsonPrivateOk({ deleted: true, slug: affected[0].slug, title: affected[0].title });
    } catch {
      return jsonUnavailable("Catalogue mutation could not be confirmed");
    }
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
