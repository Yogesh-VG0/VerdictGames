import { catalogueSearchMatch } from '../database/search-source-index.mjs';
import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';

const digest = /^[a-f0-9]{64}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const searchLimit = 75;
const pageSize = 25;

export function parseCompactLookup(path, params) {
  if (path === '/api/internal/activity') {
    const canonicalSlug = params.get('slug');
    return slug.test(canonicalSlug ?? '') && params.size === 1 ? { kind: 'activity', slug: canonicalSlug } : null;
  }
  if (path === '/api/internal/compare') {
    const g1 = params.get('g1');
    const g2 = params.get('g2');
    return slug.test(g1 ?? '') && slug.test(g2 ?? '') && [...params.keys()].length === 2 ? { kind: 'compare', g1, g2 } : null;
  }
  const query = (params.get('q') ?? '').normalize('NFC').trim().toLowerCase();
  const platform = params.get('platform') ?? 'All';
  const genre = params.get('genre') ?? '';
  const year = params.get('year') ?? '';
  const monetization = params.get('monetization') ?? 'All';
  const page = Number(params.get('page') ?? '1');
  if ((!query && !genre && !year && platform === 'All' && monetization === 'All') ||
      (query && Array.from(query).length < 3) || query.length > 100 || /[\p{Cc}\p{Cf}]/u.test(query) ||
      params.get('sort') !== 'relevance' || ['Android', 'iOS'].includes(platform) ||
      [platform, genre, monetization].some(value => value.length > 48) ||
      year && !/^\d{4}$/.test(year) || !Number.isSafeInteger(page) || page < 1 || page > 400) return null;
  return { kind: 'search', query, platform, genre, year, monetization, page };
}

const visibilitySql = `SELECT e.active_generation AS certificate,
  (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 65)) AS denied
  FROM visibility_epoch e JOIN visibility_certificate c ON c.generation=e.active_generation AND c.epoch=e.epoch
  WHERE e.slot=1 AND c.manifest_sha256=e.active_generation
  AND NOT EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL)`;

const publishedIgdb = `CASE WHEN g.detail->>'igdb_id'=g.detail->>'$.published_igdb.id'
    AND g.detail->>'igdb_rating'=g.detail->>'$.published_igdb.rating'
    AND g.detail->>'critic_score'=g.detail->>'igdb_rating' AND g.detail->>'rawg_metacritic' IS NULL
    THEN json(g.detail->'published_igdb') END`;
const searchSql = `WITH hits AS MATERIALIZED (SELECT rowid AS ordinal FROM search_text WHERE search_text MATCH ? ORDER BY rowid LIMIT 76),
  ordered AS MATERIALIZED (SELECT g.id, g.slug, ROW_NUMBER() OVER(
    ORDER BY CASE WHEN g.title_key=? THEN 0 WHEN instr(g.title_key,?)>0 THEN 1 ELSE 2 END, hits.ordinal) AS position
    FROM hits JOIN search_source s ON s.ordinal=hits.ordinal JOIN game g ON g.id=s.evidence->>'id'
    WHERE g.id NOT IN (SELECT value FROM json_each(?))),
  visible AS (SELECT id, slug, position FROM ordered ORDER BY position LIMIT 25 OFFSET ?)
  SELECT (SELECT count(*) FROM hits) AS candidates,(SELECT count(*) FROM ordered) AS total,
    json_group_array(json_object('id',g.id,'slug',g.slug,'publishedIgdb',${publishedIgdb}) ORDER BY visible.position) AS identities
  FROM visible JOIN game g ON g.id=visible.id`;

const comparisonSql = `SELECT json_group_array(json_object('id',g.id,'slug',g.slug,'publishedIgdb',${publishedIgdb},
    'publishedMetadata',json(g.detail->'published_metadata'))) AS identities
  FROM game g WHERE g.slug IN (?,?) AND g.id NOT IN (SELECT value FROM json_each(?))`;

const activitySql = `SELECT g.id,g.slug,p.provider_app_id AS steamAppId,p.recorded_at AS observedAt,p.player_count AS count
  FROM game g JOIN hosted_player_latest p ON p.game_id=g.id AND p.provider_app_id=CAST(g.detail->>'steam_app_id' AS INTEGER)
  WHERE g.slug=? AND g.id NOT IN (SELECT value FROM json_each(?))`;

export async function readCompactLookup(env, request, expected, grant, clock = Date.now) {
  const vista = await env.VISIBILITY.prepare(visibilitySql).bind().first();
  if (!digest.test(vista?.certificate ?? '') || typeof vista.denied !== 'string' || JSON.parse(vista.denied).length > 64) return null;
  const pointer = await env.CATALOGUE.prepare(`SELECT generation,certificate,expires_at FROM browse_release
    WHERE slot=1 AND certificate=? AND observed_at<=? AND expires_at>?`).bind(vista.certificate, clock(), clock()).all();
  const [release] = pointer.results;
  if (!digest.test(release?.generation ?? '') || expected && expected !== release.generation) return null;
  let query;
  if (request.kind === 'activity') query = env.CATALOGUE.prepare(activitySql).bind(request.slug, vista.denied);
  else if (request.kind === 'compare') query = env.CATALOGUE.prepare(comparisonSql).bind(request.g1, request.g2, vista.denied);
  else query = env.CATALOGUE.prepare(searchSql).bind(catalogueSearchMatch(request), request.query, request.query, vista.denied,
    (request.page - 1) * pageSize);
  const result = await query.all();
  const counts = [pointer.meta?.rows_read, result.meta?.rows_read];
  if (counts.some(value => !Number.isSafeInteger(value) || value < 0) || counts[0] + counts[1] > grant.hold) {
    await grant.stub.close(grant.start);
    return null;
  }
  if (!result.success || !await visibilityPermitsServing(env.VISIBILITY, vista.certificate, vista.certificate) ||
      clock() >= Math.min(grant.deadline, release.expires_at)) return null;
  const projection = result.results[0];
  if (request.kind === 'activity') {
    const observed = Date.parse(projection?.observedAt ?? '');
    return projection && Number.isSafeInteger(projection.count) && projection.count >= 0 &&
      Number.isSafeInteger(projection.steamAppId) && projection.steamAppId > 0 && observed <= clock() &&
      observed > clock() - 8 * 3_600_000 ? { release, data: projection } : null;
  }
  const identities = JSON.parse(projection?.identities ?? '[]');
  if (request.kind === 'search' && (!projection?.total || projection.candidates > searchLimit)) return null;
  if (request.kind === 'compare') {
    const game1 = identities.find(row => row.slug === request.g1);
    const game2 = identities.find(row => row.slug === request.g2);
    return game1 && game2 ? { release, data: { game1, game2 } } : null;
  }
  const offset = (request.page - 1) * pageSize;
  return { release, data: { items: identities, total: projection.total, page: request.page,
    pageSize, hasMore: offset + pageSize < projection.total, totalIsExact: true } };
}
