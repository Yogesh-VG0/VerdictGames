import { catalogueRankKeys } from './catalogue-rank-keys.mjs';
import { chartPostings } from './discovery-charts.mjs';
import { hasLegacyWrongSteamBlend } from '../../../src/lib/utils/steam-identity.mjs';
import { hasConflictingIgdbIdentity, reviewedGameMetadata } from '../../../src/lib/utils/reviewed-game-metadata.mjs';
import { reviewedSteamDiscoveryModes } from '../../../src/lib/utils/reviewed-discovery-modes.mjs';
import { SEARCH_GENRE_OPTIONS } from '../../../src/lib/utils/search-genres.mjs';

export const schema = [
  `CREATE TABLE game (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
    title_key TEXT NOT NULL, developer_key TEXT NOT NULL, publisher_key TEXT NOT NULL, rank INTEGER NOT NULL,
    card TEXT NOT NULL, detail TEXT NOT NULL, facets TEXT NOT NULL)`,
  `CREATE TABLE facet (kind TEXT NOT NULL, key TEXT NOT NULL, rank INTEGER NOT NULL, game_id TEXT NOT NULL REFERENCES game(id),
    PRIMARY KEY (kind, key, rank)) WITHOUT ROWID`,
  `CREATE VIRTUAL TABLE game_search USING fts5(title_key, developer_key, publisher_key, tokenize='trigram')`,
];

export const gameOrder = (left, right) =>
  (right.verdict_score ?? -1) - (left.verdict_score ?? -1)
  || (right.confidence ?? -1) - (left.confidence ?? -1)
  || right.score - left.score || left.id.localeCompare(right.id);

export function developerSlug(value) {
  return value.toLowerCase().trim().replace(/\s+/g, '-').replace(/&/g, '-and-')
    .replace(/[^\w-]+/g, '').replace(/--+/g, '-').replace(/^-+|-+$/g, '');
}

const normalize = value => value.normalize('NFC').toLowerCase().trim();
const browseGenreTags = new Set(SEARCH_GENRE_OPTIONS);
const filterKinds = ['genre', 'platform', 'year', 'monetization'];
const reviewFloors = [100, 1000, 10000];
const supportedModes = new Set(['co-op', 'multiplayer']);
const batchLimit = 128;
const pageLimit = 24;

export function* catalogueRows(games, previousRanks = [], discoveryEvidence, charts) {
  if (charts && !discoveryEvidence) throw new Error('Charts require discovery facets');
  const postings = charts && chartPostings(games, charts);
  // A rejected critic association changes the displayed score. Use that
  // same score for discovery ordering while preserving the original detail.
  const ordered = games.map(game => {
    const reviewed = discoveryEvidence ? reviewedGameMetadata(game) : null;
    const rating = reviewed?.verdict_score === undefined ? game : {
      id: game.id, verdict_score: reviewed.verdict_score, score: reviewed.score, confidence: reviewed.confidence,
    };
    return { game, reviewed, rating };
  }).sort((a, b) => gameOrder(a.rating, b.rating));
  const ranks = catalogueRankKeys(previousRanks, ordered.map(entry => entry.game.id));
  const discoveryWitnesses = new Set();
  for (const [index, { game, reviewed, rating }] of ordered.entries()) {
    const rank = ranks[index];
    const { verdict_score, confidence, score } = rating;
    const { id, slug, title, cover_image, genres, platforms,
      developer, publisher, release_date, release_status, monetization, explore_primary_safe } = game;
    const searchable = [title, developer, publisher].map(normalize);
    const browse = explore_primary_safe !== false && Boolean(cover_image);
    const effectiveDate = reviewed?.reviewed_identity_release_date ?? reviewed?.release_date ?? release_date;
    const price = reviewed?.monetization ?? monetization;
    const facets = {
      genre: [...new Set([...genres.filter(Boolean),
        ...(discoveryEvidence ? (game.tags ?? []).filter(tag => browseGenreTags.has(tag)) : [])].map(normalize))],
      platform: [...new Set((reviewed?.platforms ?? platforms).filter(Boolean).map(normalize))],
      year: effectiveDate ? [effectiveDate.slice(0, 4)] : [],
      monetization: price ? [normalize(price)] : [],
    };
    const card = { id, slug, title, cover_image, verdict_score, confidence, score, genres, platforms, developer, publisher,
      release_date, release_status, monetization };
    const indexedFacets = browse ? [['browse', '', rank, id]] : [];
    if (postings?.has(id)) indexedFacets.push(...postings.get(id));
    if (browse) for (const kind of filterKinds) {
      for (const value of facets[kind]) indexedFacets.push([kind, value, rank, id]);
    }
    if (discoveryEvidence && Number.isSafeInteger(game.igdb_id) && game.igdb_id > 0)
      indexedFacets.push(['provider-igdb', String(game.igdb_id), rank, id]);
    // Opt in on a future generation so a staged plan's bytes and ranks stay
    // identical. Mode evidence must be separately qualified for this identity.
    if (browse && discoveryEvidence) {
      const count = game.review_count;
      if (Number.isSafeInteger(count) && !hasLegacyWrongSteamBlend(game)) for (const floor of reviewFloors) {
        if (count >= floor) indexedFacets.push(['min-reviews', String(floor), rank, id]);
      }
      if (!discoveryWitnesses.has('review-counts-v1') && indexedFacets.some(([kind]) => kind === 'min-reviews')) {
        indexedFacets.push(['discovery-ready', 'review-counts-v1', 0, id]);
        discoveryWitnesses.add('review-counts-v1');
      }
      const proof = discoveryEvidence.get(id);
      const modes = new Set(reviewedSteamDiscoveryModes(game));
      if (proof?.source === 'igdb' && Number.isSafeInteger(proof.providerId) && proof.providerId > 0 &&
          !hasConflictingIgdbIdentity(game.steam_app_id, game.igdb_id, game.rawg_id) &&
          proof.providerId === game.igdb_id && proof.slug === slug && Array.isArray(proof.modes)) {
        for (const mode of proof.modes) if (supportedModes.has(mode)) modes.add(mode);
      }
      for (const mode of modes) {
        indexedFacets.push(['mode', mode, rank, id]);
        const key = mode + '-v1';
        if (!discoveryWitnesses.has(key)) {
          indexedFacets.push(['discovery-ready', key, 0, id]);
          discoveryWitnesses.add(key);
        }
      }
    }
    if (developerSlug(developer)) indexedFacets.push(['developer', developerSlug(developer), rank, id]);
    if (developerSlug(publisher)) indexedFacets.push(['publisher', developerSlug(publisher), rank, id]);
    yield {
      game: [id, slug, title, ...searchable, rank, JSON.stringify(card), JSON.stringify(game), JSON.stringify(facets)],
      search: [rank, ...searchable],
      facets: indexedFacets,
    };
  }
}

export const statements = {
  game: 'INSERT INTO game (id,slug,title,title_key,developer_key,publisher_key,rank,card,detail,facets) VALUES',
  search: 'INSERT INTO game_search (rowid,title_key,developer_key,publisher_key) VALUES',
  facets: 'INSERT INTO facet (kind,key,rank,game_id) VALUES',
};

export function placeholders(row) {
  return `(${row.map(() => '?').join(',')})`;
}

export const insertRankIndex = 'CREATE UNIQUE INDEX game_rank ON game(rank)';

function browseFilters(params) {
  const filters = filterKinds.flatMap(kind => {
    const key = normalize(params.get(kind) ?? '');
    if (key.length > 48) throw new RangeError('Filter value is too long.');
    return key ? [[kind, key]] : [];
  });
  const floor = params.get('minReviews');
  const mode = params.get('mode');
  if (floor !== null && !reviewFloors.some(value => String(value) === floor)) throw new RangeError('Invalid minimum review count.');
  if (mode !== null && !supportedModes.has(mode)) throw new RangeError('Invalid game mode.');
  if (floor !== null) filters.push(['min-reviews', floor]);
  if (mode !== null) filters.push(['mode', mode]);
  return filters;
}

export function compileCatalogueQuery(route, params) {
  switch (route) {
    case 'game': {
      const slug = params.get('slug') ?? '';
      if (!/^[a-z0-9-]{1,100}$/i.test(slug)) throw new RangeError('Invalid game slug.');
      return { sql: 'SELECT detail FROM game WHERE slug = ?', params: [slug] };
    }
    case 'developer':
    case 'publisher': {
      const key = params.get('slug') ?? '';
      if (!/^[a-z0-9_-]{1,100}$/.test(key)) throw new RangeError('Invalid directory slug.');
      return {
        sql: `SELECT facet.rank, game.card FROM facet JOIN game ON game.id = facet.game_id
              WHERE facet.kind = ? AND facet.key = ? AND facet.rank > ? ORDER BY facet.rank LIMIT ?`,
        params: [route, key, cursor(params), pageLimit],
      };
    }
    case 'search': {
      const query = normalize(params.get('q') ?? '');
      if (Array.from(query).length < 3 || Array.from(query).length > 48 || /[\p{Cc}\p{Cf}]/u.test(query)) {
        throw new RangeError('Search needs 3 to 48 characters.');
      }
      // The index's own iteration order defines the capped cohort. Limit before joining or sorting.
      const literal = `"${query.replaceAll('"', '""')}"`;
      return {
        sql: `WITH candidates AS MATERIALIZED (SELECT rowid FROM game_search WHERE game_search MATCH ? LIMIT ?)
              SELECT game.rank, game.card, (SELECT count(*) FROM candidates) AS cohort FROM candidates
              JOIN game ON game.rank = candidates.rowid
              ORDER BY CASE WHEN game.title_key = ? THEN 0 WHEN instr(game.title_key, ?) > 0 THEN 1 ELSE 2 END,
                game.rank LIMIT ?`,
        params: [literal, batchLimit + 1, query, query, pageLimit],
      };
    }
    case 'browse': {
      const filters = browseFilters(params);
      // A selective lead term helps common combinations. Additional terms filter only within the bounded cohort.
      const lead = filters.find(([kind]) => kind === 'year')
        ?? filters.find(([kind]) => kind === 'mode' || kind === 'min-reviews') ?? filters[0] ?? ['browse', ''];
      const remainder = filters.filter(([kind]) => kind !== lead[0]);
      if (remainder.length === 0) return {
        sql: `WITH candidates AS MATERIALIZED (SELECT rank,game_id FROM facet
                WHERE kind=? AND key=? AND rank>? ORDER BY rank LIMIT ?)
              SELECT json_group_array(json(game.card) ORDER BY candidates.rank) AS cards,
                max(candidates.rank) AS last_hit, max(candidates.rank) AS scanned_through, count(*) AS scanned
              FROM candidates JOIN game ON game.id=candidates.game_id`,
        params: [...lead, cursor(params), pageLimit],
      };
      const predicates = remainder.map(([kind]) => `EXISTS (SELECT 1 FROM facet AS other
        WHERE other.kind = '${kind}' AND other.key = ? AND other.rank = candidates.rank)`);
      return {
        sql: `WITH candidates AS MATERIALIZED (SELECT rank, game_id FROM facet
                 WHERE kind = ? AND key = ? AND rank > ? ORDER BY rank LIMIT ?),
              hits AS MATERIALIZED (SELECT candidates.rank, candidates.game_id FROM candidates
                 ${predicates.length ? `WHERE ${predicates.join(' AND ')}` : ''} ORDER BY candidates.rank LIMIT ?),
              boundaries AS (SELECT max(rank) AS scanned_through, count(*) AS scanned FROM candidates),
              page AS (SELECT json_group_array(json(game.card) ORDER BY hits.rank) AS cards, max(hits.rank) AS last_hit
                FROM hits JOIN game ON game.id = hits.game_id)
              SELECT cards, last_hit, scanned_through, scanned FROM page CROSS JOIN boundaries`,
        params: [...lead, cursor(params), remainder.length ? batchLimit : pageLimit,
          ...remainder.map(([, value]) => value), pageLimit],
      };
    }
    default: throw new RangeError('Unknown catalogue route.');
  }
}

export function browsePage(result, params) {
  const cards = JSON.parse(result.cards);
  const limit = browseFilters(params).length > 1 ? batchLimit : pageLimit;
  const next = cards.length === pageLimit ? result.last_hit : result.scanned >= limit ? result.scanned_through : null;
  return { cards, next };
}

function cursor(params) {
  const value = params.get('after') ?? '0';
  if (!/^\d{1,9}$/.test(value)) throw new RangeError('Invalid catalogue cursor.');
  return Number(value);
}
