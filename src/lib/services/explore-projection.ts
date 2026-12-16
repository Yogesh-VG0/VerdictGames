import type { RawgListGameItem } from '@/lib/api';
import type { CataloguePage } from './explore-query';
import type { ReleaseTiming } from '@/lib/utils/release-timing';
import { selectCatalogueArtwork } from '@/lib/utils/artwork';
import { mapGameRowAt } from '@/lib/db/mappers';
import { hasEarlyAccessSignal } from '@/lib/utils/release-status';

export const catalogueGenreDefinition = 'Primary games classified in the selected catalogue genre, ordered by review volume. Highest-rated sorting requires at least 100 reviews.';

// Shared by the live SQL response and the private generation builder.
export function projectExploreRow(
  row: CataloguePage['rows'][number], now: number, releaseTiming?: ReleaseTiming,
): RawgListGameItem {
  const earlyAccess = hasEarlyAccessSignal(row);
  return {
    catalogueId: row.id, rawgId: row.rawg_id || 0, slug: row.slug, name: row.title,
    ...selectCatalogueArtwork(row), tags: row.tags || [], released: row.release_date,
    ...(releaseTiming ? { releaseTiming } : {}),
    tba: !row.release_date || Boolean(releaseTiming && earlyAccess && row.release_date <= new Date(now).toISOString().slice(0, 10)),
    earlyAccess, metricSource: 'catalogue', verdictScore: mapGameRowAt(row, now).score,
    rankingScore: row.ranking_score, catalogueAdded: row.created_at,
    ...(row.rank ? { rank: row.rank } : {}),
    rating: 0, ratingsCount: row.review_count || 0, metacritic: null, added: 0, toplay: 0, playing: 0, owned: 0,
    platforms: row.platforms || [], genres: row.genres || [], screenshots: [], clip: null,
  };
}
