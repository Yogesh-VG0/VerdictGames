import { rankCatalogueCohort } from './catalogue-discovery-ranking';
import { reviewedCatalogueReleases, reviewedPendingCatalogueReleases } from './reviewed-catalogue-releases';
import type { GameRow } from '@/lib/supabase/types';

export const materializedBrowseSorts = ['relevance', 'recently-added', 'newest', 'upcoming', 'top-rated'] as const;

const knownReleases = new Set<string>(reviewedCatalogueReleases.map(row => row.slug));
const knownUpcoming = new Set<string>(reviewedPendingCatalogueReleases.map(row => row.slug));
const released = new Set(['released', 'full release', 'full_release', 'full-release']);
const pending = new Set(['upcoming', 'unreleased', 'announced', 'coming_soon', 'coming-soon', 'tba', 'early_access', 'early-access']);

type BrowseInput = GameRow & { explore_primary_safe?: boolean | null; explore_early_access?: boolean | null };

export function generateBrowseOrder(games: BrowseInput[], observedAt: number) {
  const eligible = games.filter(row => row.explore_primary_safe !== false && row.cover_image);
  const today = new Date(observedAt).toISOString().slice(0, 10);
  const fiveYearsAgo = new Date(observedAt);
  fiveYearsAgo.setUTCFullYear(fiveYearsAgo.getUTCFullYear() - 5);
  const cutoff = fiveYearsAgo.toISOString().slice(0, 10);
  const byId = (a: GameRow, b: GameRow) => a.id.localeCompare(b.id);
  const byScore = (a: GameRow, b: GameRow) => (b.verdict_score ?? -Infinity) - (a.verdict_score ?? -Infinity);
  const recentRelease = (a: GameRow, b: GameRow) => (b.release_date || '\uffff').localeCompare(a.release_date || '\uffff');
  const recentCreation = (a: GameRow, b: GameRow) => (b.created_at || '\uffff').localeCompare(a.created_at || '\uffff');

  // Match the incumbent's bounded cohorts before applying its catalogue ranking.
  return materializedBrowseSorts.map(sort => {
    let items: GameRow[];
    let limit = 500;
    switch (sort) {
      case 'relevance':
        limit = 300;
        items = eligible.filter(row => (row.review_count ?? 0) >= 10 && row.score >= 55)
          .sort((a, b) => Number(b.trending ?? false) - Number(a.trending ?? false) || byScore(a, b) || recentRelease(a, b) || byId(a, b));
        break;
      case 'recently-added':
        limit = 1000;
        items = eligible.filter(row => row.release_date && row.release_date <= today && row.release_date >= cutoff &&
          row.score > 0 && !row.is_provisional && row.verdict_label && row.verdict_label !== 'COMING SOON')
          .sort((a, b) => recentCreation(a, b) || byId(a, b));
        break;
      case 'newest':
        items = eligible.filter(row => row.release_date && row.release_date <= today &&
          (released.has(row.release_status ?? '') || knownReleases.has(row.slug)))
          .sort((a, b) => recentRelease(a, b) || byId(a, b));
        break;
      case 'upcoming':
        items = eligible.filter(row => row.release_date && row.release_date > today || pending.has(row.release_status ?? '') ||
          (row.explore_early_access && !released.has(row.release_status ?? '')) || knownUpcoming.has(row.slug))
          .sort((a, b) => recentRelease(b, a) || byId(a, b));
        break;
      case 'top-rated':
        items = [...eligible].sort((a, b) => byScore(a, b) || (b.confidence ?? -Infinity) - (a.confidence ?? -Infinity) ||
          b.score - a.score || byId(a, b));
        break;
    }
    const cohort = items.slice(0, limit);
    const classified = sort === 'relevance' || sort === 'recently-added' || sort === 'upcoming';
    const order = rankCatalogueCohort(cohort, { query: '', sort }, classified, observedAt);
    return { sort, exact: cohort.length < limit, identities: order.map(({ id, slug }) => ({ id, slug })) };
  });
}
