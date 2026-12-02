import { catalogueRankKeys } from "./catalogue-rank-keys.mjs";

export const searchSourceSchema = [
  `CREATE TABLE search_source (ordinal INTEGER PRIMARY KEY, evidence TEXT NOT NULL)`,
  `CREATE VIRTUAL TABLE search_text USING fts5(title, developer, publisher, facets, shorts,
    tokenize='trigram case_sensitive 1', detail='full', content='', columnsize=0)`,
];

export const RELEVANCE_LIMIT = 150;

// This matches the application's initial PostgreSQL order. Confidence only
// affects the later ranking stage. An ordinal belongs to a single generation.
const sourceOrder = (a, b) => (b.verdict_score ?? -Infinity) - (a.verdict_score ?? -Infinity)
  || (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id);

const mobileStores = { Android: "google_play", iOS: "app_store" };

export function createSearchSource(games, verifiedMobile, previousRanks = []) {
  const source = [];
  const texts = [];
  const verifiedByStore = new Map(Object.values(mobileStores).map(store => [store, new Set()]));
  if (verifiedMobile !== undefined) {
    const eligible = new Set(games.map(game => game.id));
    if (!Array.isArray(verifiedMobile)) throw new TypeError("Verified mobile mappings must be an array.");
    for (const { game_id, store, is_verified } of verifiedMobile) {
      if (!eligible.has(game_id) || !verifiedByStore.has(store) || is_verified !== true) {
        throw new Error("Unexpected mobile listing in the public projection.");
      }
      verifiedByStore.get(store).add(game_id);
    }
  }
  const ordered = [...games].sort(sourceOrder);
  const ranks = catalogueRankKeys(previousRanks, ordered.map(game => game.id));
  for (const [index, game] of ordered.entries()) {
    const ordinal = ranks[index];
    const { id, title, cover_image, developer, publisher, franchise, steam_app_id,
      current_players, verdict_score, score, review_count, confidence, release_date,
      is_provisional, verdict_label, release_status } = game;
    const evidence = { id, title, cover_image, developer, publisher, franchise, steam_app_id,
      current_players, verdict_score, score, review_count, confidence, release_date, is_provisional, verdict_label, release_status };
    const facets = [
      ...[...new Set(game.platforms)].map(value => token("p", value)),
      ...[...new Set([...game.genres, ...game.tags])].map(value => token("g", value)),
      ...(release_date ? [token("y", release_date.slice(0, 4))] : []),
      ...(game.monetization ? [token("m", game.monetization)] : []),
      ...(steam_app_id === 730 ? [token("s", "730")] : []),
    ];
    if (verifiedMobile !== undefined) {
      for (const [platform, store] of Object.entries(mobileStores)) {
        const verified = verifiedByStore.get(store);
        if (verified.size ? verified.has(id) : game.platforms.includes(platform)) facets.push(token("mobile", platform));
      }
    }
    source.push([ordinal, JSON.stringify(evidence)]);
    const text = [title, developer, publisher].map(value => value.toLowerCase());
    const keys = new Set();
    for (const field of text) {
      const chars = Array.from(field);
      for (let start = 0; start < chars.length; start++) {
        if (chars[start].trim()) keys.add(chars[start]);
        if (start + 1 < chars.length && chars[start].trim() && chars[start + 1].trim()) {
          keys.add(chars[start] + chars[start + 1]);
        }
      }
    }
    texts.push([ordinal, ...text, facets.join(" "), ["|all|", ...[...keys].map(key => token("q", key))].join(" ")]);
  }
  return { source, texts };
}

export const searchSourceInsert = {
  source: "INSERT INTO search_source(ordinal,evidence) VALUES (?,?)",
  texts: "INSERT INTO search_text(rowid,title,developer,publisher,facets,shorts) VALUES (?,?,?,?,?,?)",
};

const platformFamilies = {
  "PlayStation 5": ["PlayStation 5", "PlayStation 4"],
  "Xbox Series X|S": ["Xbox Series X|S", "Xbox One"],
  "Nintendo Switch": ["Nintendo Switch", "Nintendo Switch 2"],
};

export function scopedCatalogueSearch(state, hasVerifiedMobile = false) {
  const query = state.query.toLowerCase();
  if (query.length > 200 || /[\p{Cc}\p{Cf}]/u.test(query)) throw new RangeError("Invalid search text.");
  const mobile = Object.hasOwn(mobileStores, state.platform);
  if (mobile && !hasVerifiedMobile) throw new RangeError("Verified mobile store search is unavailable.");
  if (state.year && !/^\d{4}$/.test(state.year)) throw new RangeError("Invalid release year.");
  const groups = [];
  if (mobile) {
    groups.push([token("mobile", state.platform)]);
  } else if (state.platform !== "All") {
    const platforms = Object.hasOwn(platformFamilies, state.platform) ? platformFamilies[state.platform] : [state.platform];
    groups.push(platforms.map(value => token("p", value)));
  }
  if (state.genre) groups.push([token("g", state.genre)]);
  if (state.year) groups.push([token("y", state.year)]);
  if (state.monetization !== "All") groups.push([token("m", state.monetization)]);
  return { query, groups, short: query && Array.from(query).length < 3 ? token("q", query) : null };
}

export function catalogueSearchMatch(state, hasVerifiedMobile = false) {
  const { query, groups, short } = scopedCatalogueSearch(state, hasVerifiedMobile);
  const conditions = groups.map(group => `(${group.map(value => `facets : ${literal(value)}`).join(" OR ")})`);
  const textFields = "{title developer publisher}";
  if (query) {
    const match = query === "counter strike 2"
      ? `(${textFields} : ${literal(query)} OR title : "counter-strike 2" OR facets : ${literal(token("s", "730"))})`
      : short ? `shorts : ${literal(short)}` : `${textFields} : ${literal(query)}`;
    conditions.unshift(match);
  }
  return conditions.join(" AND ") || 'shorts : "|all|"';
}

export function compileSourceSearch(state, hasVerifiedMobile = false) {
  if (!state.query) throw new RangeError("Invalid search text.");
  return {
    sql: `WITH matches AS MATERIALIZED (SELECT rowid AS ordinal FROM search_text WHERE search_text MATCH ? ORDER BY rowid LIMIT ?),
      ranked AS (SELECT s.evidence FROM matches AS m CROSS JOIN search_source AS s
        WHERE s.ordinal=m.ordinal ORDER BY m.ordinal LIMIT ${RELEVANCE_LIMIT})
      SELECT (SELECT count(*) FROM matches) AS work, count(*) AS selected,
        json_group_array(json(evidence)) AS evidence FROM ranked`,
    params: [catalogueSearchMatch(state, hasVerifiedMobile), RELEVANCE_LIMIT + 1],
    window: RELEVANCE_LIMIT,
  };
}

// Delimit encoded exact values on both ends so "Action" cannot match "Action RPG".
function token(kind, value) {
  return `|${kind}:${encodeURIComponent(value)}|`;
}

function literal(query) {
  return `"${query.replaceAll('"', '""')}"`;
}

export function isReleasedSourceCandidate(row, now) {
  if (!row.cover_image || row.is_provisional || row.verdict_label === "COMING SOON") return false;
  if (!row.release_date) return true;
  const timestamp = Date.parse(row.release_date);
  const today = Date.parse(new Date(now).toISOString().slice(0, 10));
  return timestamp <= today && ((row.review_count ?? 0) > 0 || (today - timestamp) / 86400000 <= 14);
}
