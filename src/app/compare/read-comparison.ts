import { withdrawnCatalogueFallback } from "@/lib/catalogue-withdrawal-fallback";
import { reviewedGameMetadata } from "@/lib/utils/reviewed-game-metadata.mjs";
import { reviewedCataloguePortrait } from "@/lib/utils/artwork";
import { mapGameRow } from "@/lib/db/mappers";
import { getPublicSupabase, hasPublicSupabaseEnv } from "@/lib/supabase/public";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { hasUnavailableStatus } from "@/lib/utils/release-status";
import type { GameRow } from "@/lib/supabase/types";
import { applyPublishedIgdb, applyPublishedMetadata, readPreparedComparison, type PublicationProjection } from '@/lib/services/edge-prepared-browse';

export const comparisonSlug = /^[a-z0-9-]{1,100}$/;

const posterFields = 'id,slug,title,cover_image,is_featured_manual,steam_app_id,rawg_id,igdb_id,is_adult,release_status,tags,genres,description';
type PosterRow = Pick<GameRow, 'id' | 'slug' | 'title' | 'cover_image' | 'is_featured_manual' | 'steam_app_id' |
  'rawg_id' | 'igdb_id' | 'is_adult' | 'release_status' | 'tags' | 'genres' | 'description'>;

// The single selection needs the same visibility and edition checks but no
// rating, price, media gallery or review data. Keep the API on full rows.
export async function readComparisonPoster(slug: string) {
  if (!comparisonSlug.test(slug) || withdrawnCatalogueFallback('/game/' + slug)) return null;
  if (!hasPublicSupabaseEnv()) throw new Error("Comparison unavailable");
  const supabase = getPublicSupabase();
  const prepared = await readPreparedComparison(slug, slug, null);
  const read = async (column: 'id' | 'slug', value: string) => {
    const { data, error } = await supabase.from('games').select(posterFields).in(column, [value]);
    if (error) throw error;
    return data?.find(row => row.slug === slug && row[column] === value && visible(row));
  };
  const indexed = prepared && await read('id', prepared.ids[0]);
  const source = indexed && prepared && Date.now() < prepared.expiresAt ? indexed : await read('slug', slug);
  if (!source) return null;
  const row = { ...source, ...reviewedGameMetadata(source) };
  return {
    slug: row.slug, title: row.title,
    coverImage: reviewedCataloguePortrait(row) ?? (typeof row.cover_image === 'string' ? row.cover_image : ''),
  };
}

function visible(row: PosterRow) {
  return isPublicSafeGame(row) && !hasUnavailableStatus(row);
}

export async function readComparison(g1: string, g2: string, publication: PublicationProjection | null = null) {
  if (withdrawnCatalogueFallback('/game/' + g1) || withdrawnCatalogueFallback('/game/' + g2)) return null;
  if (!hasPublicSupabaseEnv()) throw new Error("Comparison unavailable");
  const supabase = getPublicSupabase();
  const prepared = await readPreparedComparison(g1, g2, publication);

  const read = async (column: 'id' | 'slug', values: string[]) => {
    const { data, error } = await supabase.from('games').select('*').in(column, values) as { data: GameRow[] | null; error: unknown };
    if (error) throw error;
    return (data ?? []).filter(visible);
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
