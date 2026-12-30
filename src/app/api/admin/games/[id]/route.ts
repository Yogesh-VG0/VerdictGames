import { validId } from "@/lib/api/valid-id";
import { NextRequest } from "next/server";
import { jsonPrivateOk, jsonError, jsonNotFound, jsonUnavailable } from "@/lib/api/response";
import { requireAdmin } from "@/lib/admin";
import { getServerSupabase } from "@/lib/supabase/server";
import { mapGameRow } from "@/lib/db/mappers";
import type { GameRow } from "@/lib/supabase/types";
import { updateGuardedGame } from "@/lib/services/source-game-mutation";

function gameResponse(game: GameRow | null) {
  const response = jsonPrivateOk(game ? mapGameRow(game) : null);
  if (game) response.headers.set("X-Verdict-Game-Revision", game.slug + ":" + game.updated_at);
  return response;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { error } = await requireAdmin();
  if (error) return error;

  const { id } = await params;
  if (!validId(id)) return jsonError("Invalid ID", 400);
  const supabase = getServerSupabase();

  const { data } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .maybeSingle() as { data: GameRow | null };

  if (!data) return jsonNotFound("Game");
  return gameResponse(data);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, error: authErr } = await requireAdmin();
  if (authErr) return authErr;

  const { id } = await params;
  if (!validId(id)) return jsonError("Invalid ID", 400);
  const body = await request.json();
  const supabase = getServerSupabase();

  const allowedFields = [
    "title", "subtitle", "description", "score", "verdict_label", "verdict_summary",
    "pros", "cons", "monetization", "performance_notes", "monetization_notes",
    "featured", "trending", "genres", "tags", "platforms",
    "cover_image", "header_image", "steam_url", "trailer_url",
    "screenshots", "trailer_thumbnail", "developer", "publisher",
    "release_date", "franchise", "website_url", "wikipedia_url",
    "metacritic_url", "reddit_url", "igdb_url", "play_store_url",
    "is_provisional", "release_status",
  ];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updates: Record<string, any> = {};
  for (const key of allowedFields) {
    if (body[key] !== undefined) {
      updates[key] = body[key];
    }
  }

  if (Object.keys(updates).length === 0) {
    return jsonError("No valid fields to update", 400);
  }

  // Fetch old values for audit diff
  const { data: oldGame } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .maybeSingle() as { data: GameRow | null };

  if (!oldGame) return jsonNotFound("Game");

  const guarded = process.env.CATALOGUE_SOURCE_MUTATION_GUARD === "1";
  let guardedWrite = false;
  let directGame: GameRow | null = null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const games = supabase.from("games") as any;
  if (guarded) {
    const revision = request.headers.get("X-Verdict-Game-Revision") ?? "";
    const separator = revision.indexOf(":");
    const expectedSlug = revision.slice(0, separator);
    const expectedUpdatedAt = revision.slice(separator + 1);
    if (separator < 1) return jsonError("Reload the game before saving", 409);
    if (body._reason != null && (typeof body._reason !== "string" || body._reason.length > 1000)) {
      return jsonError("Invalid edit reason", 400);
    }
    const result = await updateGuardedGame(supabase, id, user?.profileId ?? "",
      { slug: expectedSlug, updated_at: expectedUpdatedAt }, oldGame, updates, body._reason || null);
    if (result.status === 409) return jsonError("Game changed. Reload before saving.", 409);
    if (result.status === 500) return jsonError("Failed to update game", 500);
    if (result.status !== 200) return jsonUnavailable("Catalogue mutation could not be confirmed");
    directGame = result.game;
    guardedWrite = result.guarded;
  } else {
    updates.updated_at = new Date().toISOString();
    const { error } = await games.update(updates).eq("id", id);
    if (error) return jsonError("Failed to update game: " + (error as Error).message, 500);
  }

  // The immutable source receipt is the audit record for guarded edits and retries.
  if (!guardedWrite) {
    try {
      const fieldChanges: Record<string, { old: unknown; new: unknown }> = {};
      for (const key of Object.keys(updates)) {
        if (key === "updated_at") continue;
        const oldVal = (oldGame as Record<string, unknown>)[key];
        const newVal = updates[key];
        if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
          // Skip logging fields where both old and new are empty/null.
          const oldEmpty = oldVal == null || oldVal === "" || (Array.isArray(oldVal) && oldVal.length === 0);
          const newEmpty = newVal == null || newVal === "" || (Array.isArray(newVal) && newVal.length === 0);
          if (oldEmpty && newEmpty) continue;
          fieldChanges[key] = { old: oldVal, new: newVal };
        }
      }
      if (Object.keys(fieldChanges).length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase.from("admin_audit_log") as any).insert({
          entity_type: "game",
          entity_id: id,
          action: "update",
          field_changes: fieldChanges,
          edited_by: user?.email ?? "unknown",
          reason: body._reason || null,
        });
      }
    } catch { /* audit write is best-effort */ }
  }

  if (directGame) return gameResponse(directGame);
  const { data: updated } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .maybeSingle() as { data: GameRow | null };

  return gameResponse(updated);
}
