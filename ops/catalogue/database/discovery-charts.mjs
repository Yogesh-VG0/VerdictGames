import { companyKey } from '../../../src/lib/utils/chart-filters.mjs';
import { catalogueRankKeys } from './catalogue-rank-keys.mjs';
import { hasLegacyWrongSteamBlend } from '../../../src/lib/utils/steam-identity.mjs';
import { reviewedGameMetadata } from '../../../src/lib/utils/reviewed-game-metadata.mjs';
import { isPublicContentAllowed } from '../../../src/lib/utils/public-safety.mjs';

// Derive only from an accepted projection. The caller supplies a deterministic
// as-of day, never the clock of a resumed staging process.
export function chartPostings(games, { day, previous = [] }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
    throw new Error('A valid chart day is required');
  const eligible = games
    .map((raw) => {
      const metadata = reviewedGameMetadata(raw);
      if (metadata?.steam_app_id === null && raw.score_source === 'steam') return null;
      if (hasLegacyWrongSteamBlend(raw)) return null;
      return { ...raw, ...metadata };
    })
    .filter((g) => {
      if (!g) return false;
      const date = g.reviewed_identity_release_date ?? g.release_date;
      const state = String(g.release_status ?? '')
        .toLowerCase()
        .replace(/[-_]/g, ' ');
      return (
        g.explore_primary_safe === true &&
        !/\bdemo(?: version)?\s*$/i.test(g.title) &&
        g.cover_image &&
        isPublicContentAllowed(g) &&
        !g.is_provisional &&
        g.verdict_label !== 'COMING SOON' &&
        typeof date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        date <= day &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date &&
        (['released', 'full release'].includes(state) ||
          (!state &&
            !g.explore_early_access &&
            !g.tags?.some((x) => /^early[ _-]access$/i.test(x)) &&
            g.steam_app_id &&
            g.steam_total_count > 0)) &&
        Number.isSafeInteger(g.review_count) &&
        g.review_count >= 100 &&
        Number.isFinite(g.verdict_score) &&
        g.verdict_score > 0 &&
        g.verdict_score <= 100
      );
    });
  const score = (a, b) =>
    b.verdict_score - a.verdict_score || b.review_count - a.review_count || a.id.localeCompare(b.id);
  const charts = {
    'highest-rated': [...eligible].sort(score),
    'most-reviewed': [...eligible].sort((a, b) => b.review_count - a.review_count || score(a, b)),
    'hidden-gems': eligible.filter((g) => g.review_count < 1000 && g.verdict_score >= 80).sort(score),
  };
  const postings = new Map();
  for (const [key, rows] of Object.entries(charts)) {
    const prior = previous
      .filter(([kind, name]) => kind === 'chart' && name === key)
      .map(([, , rank, id]) => [id, rank]);
    const ranks = catalogueRankKeys(
      prior,
      rows.map((g) => g.id),
    );
    for (const [index, { id }] of rows.entries()) {
      if (!postings.has(id)) postings.set(id, []);
      postings.get(id).push(['chart', key, ranks[index], id]);
      const date = rows[index].reviewed_identity_release_date ?? rows[index].release_date;
      postings.get(id).push(['chart', key + '-' + date.slice(0, 4), ranks[index], id]);
      for (const field of ['developer', 'publisher']) {
        const value = companyKey(rows[index][field] ?? '');
        if (value && value.length <= 120)
          postings.get(id).push(['chart', key + '-' + field + '-' + value, ranks[index], id]);
      }
      if (index === 0) postings.get(id).push(['discovery-ready', key + '-v2', 0, id]);
    }
  }
  return postings;
}
