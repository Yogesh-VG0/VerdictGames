/** Resolve existing IGDB identities. Creation belongs to the hosted ingestion transaction. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, GameRow } from "../supabase/types";
import { isIgdbConfigured, resolveIgdbGameForExternalSlug } from "../external/igdb";
import { igdbEssentialRecord } from "../external/igdb-record.mjs";

export async function tryInsertGameFromIgdbSlug(
  urlSlug: string,
  supabase: SupabaseClient<Database>
): Promise<GameRow | null> {
  if (!isIgdbConfigured()) return null;

  // Public page lookups may use an existing match. Only the scheduled
  // transactional IGDB writer may create a new canonical identity.
  const { data: existing, error } = await supabase.from("games").select("*").eq("slug", urlSlug).maybeSingle();
  if (error || existing) return error ? null : existing as GameRow;
  const candidate = await resolveIgdbGameForExternalSlug(urlSlug);
  if (!candidate || !igdbEssentialRecord(candidate)) return null;
  const { data: owned, error: conflict } = await supabase.from("games").select("*").eq("igdb_id", candidate.id).maybeSingle();
  return conflict ? null : owned as GameRow | null;
}
