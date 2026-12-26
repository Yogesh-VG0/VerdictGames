import { withdrawnCatalogueFallback } from "@/lib/catalogue-withdrawal-fallback";
import { mapGameRow } from "@/lib/db/mappers";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUnavailableStatus } from "@/lib/utils/release-status";
import type { GameRow } from "@/lib/supabase/types";
import { applyPublishedIgdb, applyPublishedMetadata, readPreparedComparison, type PublicationProjection } from '@/lib/services/edge-prepared-browse';

export const comparisonSlug = /^[a-z0-9-]{1,100}$/;

// One projection for shared links and API callers. The single-game selector
// uses a self-pair so its identity and evidence follow the same policy.
export async function readComparison(g1: string, g2: string, publication: PublicationProjection | null = null) {
  if (withdrawnCatalogueFallback('/game/' + g1) || withdrawnCatalogueFallback('/game/' + g2)) return null;
  if (!hasPublicSupabaseEnv()) throw new Error("Comparison unavailable");
  const supabase = getPublicSupabase();
  const prepared = await readPreparedComparison(g1, g2, publication);

  const read = async (column: 'id' | 'slug', values: string[]) => {
    const { data, error } = await supabase.from('games').select('*').in(column, values) as { data: GameRow[] | null; error: unknown };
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
  const fallback = await read('slug', [g1, g2]);
  const first = fallback.find(row => row.slug === g1);
  const second = fallback.find(row => row.slug === g2);
  if (!first || !second) return null;
  return { games: { game1: mapGameRow(first), game2: mapGameRow(second) }, certificate: null };
}
