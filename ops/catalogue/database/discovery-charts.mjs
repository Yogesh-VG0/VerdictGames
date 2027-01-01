import { rankedEvidenceRows } from '../../../src/lib/utils/ranking-evidence.mjs';
import { eligibleForChart } from '../../../src/lib/utils/chart-content.mjs';
import { companyKey } from '../../../src/lib/utils/chart-filters.mjs';
import { catalogueRankKeys } from './catalogue-rank-keys.mjs';
import { hasLegacyWrongSteamBlend, isLegacySharedSteamListing } from '../../../src/lib/utils/steam-identity.mjs';
import { reviewedGameMetadata, hasConflictingIgdbIdentity } from '../../../src/lib/utils/reviewed-game-metadata.mjs';
import { isPublicContentAllowed } from '../../../src/lib/utils/public-safety.mjs';

// Derive only from an accepted projection. The caller supplies a deterministic
// as-of day, never the clock of a resumed staging process.
export function chartPostings(games, { day, previous = [], weighted = false, savedTypes = new Map() }) {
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
      if (!g || !eligibleForChart(g, savedTypes)) return false;
      const date = g.reviewed_identity_release_date ?? g.release_date;
      const state = String(g.release_status ?? '')
        .toLowerCase()
        .replace(/[-_]/g, ' ');
      // Older console releases frequently predate status collection. Require both
      // user and critic evidence, never just an elapsed projected release date.
      const historical = Date.parse(day) - Date.parse(date) >= 365 * 86400000 &&
        Number.isSafeInteger(g.rawg_id) && g.rawg_id > 0 && g.rawg_rating > 0 && g.rawg_rating <= 5 &&
        ((g.rawg_metacritic > 0 && g.rawg_metacritic <= 100) ||
          (g.igdb_id > 0 && g.igdb_rating > 0 && g.igdb_rating <= 100 &&
            !hasConflictingIgdbIdentity(g.steam_app_id, g.igdb_id, g.rawg_id)));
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
            ((g.steam_app_id && g.steam_total_count > 0) || historical))) &&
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
    'highest-rated': weighted ? rankedEvidenceRows(eligible) : [...eligible].sort(score),
    // Preserve the original detail page and its historical observation. Do
    // not rank an obsolete listing alongside the current app's review pool.
    'most-reviewed': eligible.filter(g=>!isLegacySharedSteamListing(g.slug,g.steam_app_id)).sort((a, b) => b.review_count - a.review_count || score(a, b)),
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
  // One entry per shared review pool. This never changes the source identities.
  const pools = new Set();
  let position = 0;
  for (const game of charts['highest-rated']) {
    const pool = game.steam_app_id && game.steam_total_count > 0
      ? 'steam:' + game.steam_app_id : game.igdb_id ? 'igdb:' + game.igdb_id : game.id;
    if (pools.has(pool)) continue;
    pools.add(pool);
    const entries = postings.get(game.id);
    entries.push(['chart', 'verdict-250', ++position, game.id]);
    const platforms = new Set((game.platforms ?? []).map(p => p === 'Xbox Series S/X' ? 'Xbox Series X|S' : p));
    for (const platform of platforms) {
      if (typeof platform === 'string' && platform && platform.length <= 40)
        entries.push(['chart', 'verdict-250-' + platform, position, game.id]);
    }
    if (position === 250) {
      entries.push(['discovery-ready', 'verdict-250-v2', 0, game.id]);
      break;
    }
  }
  return postings;
}
