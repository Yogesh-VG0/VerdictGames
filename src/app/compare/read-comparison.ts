import { withdrawnCatalogueFallback } from "@/lib/catalogue-withdrawal-fallback";
import { mapGameRow } from "@/lib/db/mappers";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUnavailableStatus } from "@/lib/utils/release-status";
import type { GameRow } from "@/lib/supabase/types";
import { applyPublishedIgdb, applyPublishedMetadata, readPreparedComparison, type PublicationProjection } from '@/lib/services/edge-prepared-browse';

export const comparisonSlug = /^[a-z0-9-]{1,100}$/;

// Keep public-safety text, release evidence and identity fields even when
// the page does not render them. Prepared publications and API clients
// still receive the full record for metadata projection.
const comparePageColumns = [
  "id", "slug", "title", "cover_image", "rawg_id", "igdb_id", "steam_app_id",
  "description", "is_adult", "tags", "genres", "platforms", "developer", "publisher",
  "release_date", "release_status", "is_provisional", "verdict_label", "verdict_score",
  "score", "confidence", "community_score", "critic_score", "user_score", "review_count",
  "igdb_rating", "rawg_metacritic", "steam_total_count", "steam_rating_label", "score_source",
  "price_deal_url", "is_free", "price_current", "price_currency", "monetization",
  "current_players", "players_updated_at", "hltb_main", "last_enriched_at", "is_featured_manual",
] satisfies readonly (keyof GameRow)[];

// With one selection the picker renders a title and a poster. Keep all
// identity, safety and release inputs even though no scores are displayed.
const pickerColumns = [
  "id", "slug", "title", "cover_image", "rawg_id", "igdb_id", "steam_app_id",
  "description", "is_adult", "tags", "genres", "release_status", "release_date",
] satisfies readonly (keyof GameRow)[];

export function readPageComparison(g1: string, g2: string) {
  return loadComparison(g1, g2, null, "page");
}

export async function readComparison(g1: string, g2: string, publication: PublicationProjection | null = null) {
  return loadComparison(g1, g2, publication, "api");
}

async function loadComparison(g1: string, g2: string, publication: PublicationProjection | null, view: "api" | "page") {
  if (withdrawnCatalogueFallback('/game/' + g1) || withdrawnCatalogueFallback('/game/' + g2)) return null;
  if (!hasPublicSupabaseEnv()) throw new Error("Comparison unavailable");
  const supabase = getPublicSupabase();
  const prepared = await readPreparedComparison(g1, g2, publication);

  const picker = view === 'page' && g1 === g2;
  const read = async (column: 'id' | 'slug', values: string[]) => {
    const fields = view === 'page' && column === 'slug' ? (picker ? pickerColumns : comparePageColumns).join(',') : '*';
    const { data, error } = await supabase.from('games').select(fields).in(column, values) as { data: GameRow[] | null; error: unknown };
    if (error) throw error;
    return (data ?? []).filter(row => isPublicSafeGame(row) && !hasUnavailableStatus(row));
  };
  if (prepared) {
    const indexed = await read('id', prepared.ids);
    const first = indexed.find(row => row.slug === g1 && row.id === prepared.ids[0]);
    const second = indexed.find(row => row.slug === g2 && row.id === prepared.ids[1]);
    if (first && second && Date.now() < prepared.expiresAt) {
      const project = (row: GameRow, position: 0 | 1) =>
        mapGameRow(applyPublishedMetadata(applyPublishedIgdb(row, prepared.ratings[position]), prepared.metadata[position]));
      return {
        games: { game1: project(first, 0), game2: project(second, 1) },
        certificate: prepared.certificate,
      };
    }
  }
  if (publication) throw new Error("Reserved comparison projection is unavailable.");
  const fallback = await read('slug', picker ? [g1] : [g1, g2]);
  const first = fallback.find(row => row.slug === g1);
  if (picker && first) {
    const selected = mapGameRow(first);
    return { games: { game1: selected, game2: selected }, certificate: null };
  }
  const second = fallback.find(row => row.slug === g2);
  if (!first || !second) return null;
  return { games: { game1: mapGameRow(first), game2: mapGameRow(second) }, certificate: null };
}
