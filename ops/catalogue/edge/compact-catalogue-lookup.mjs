import { catalogueSearchMatch } from '../database/search-source-index.mjs';
import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';
import { admittedCatalogue } from './read-admission.mjs';
import { isLegacySharedSteamListing } from '../../../src/lib/utils/steam-identity.mjs';
import { packedDiscoveryQuery } from '../database/packed-chart-blocks.mjs';
import { discoveryBrowsePage, discoveryBrowseQuery, discoveryReadBound } from './discovery-browse.mjs';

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

const certifiedVisibility = `FROM visibility_epoch e JOIN visibility_certificate c ON c.generation=e.active_generation AND c.epoch=e.epoch
  WHERE e.slot=1 AND c.manifest_sha256=e.active_generation
  AND NOT EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
  AND NOT EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)`;
const searchVisibilitySql = `SELECT e.active_generation AS certificate,
  (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 65)) AS denied
  ${certifiedVisibility}`;
const projectionVisibilitySql = `SELECT e.active_generation AS certificate ${certifiedVisibility}`;
const projectionFenceSql = `SELECT 1 AS permitted ${certifiedVisibility} AND e.active_generation=?
  AND NOT EXISTS (
    SELECT 1 FROM (SELECT ? AS game_id UNION SELECT ?) target
    WHERE (SELECT action FROM visibility_command
      WHERE game_id=target.game_id AND source_revision IS NOT NULL
      ORDER BY source_revision DESC LIMIT 1) = 'withdraw'
    OR EXISTS (SELECT 1 FROM visibility_deleted_games WHERE game_id=target.game_id)
`;
const withHiddenGames = projectionFenceSql + ' OR EXISTS (SELECT 1 FROM source_hidden_game WHERE game_id=target.game_id))';
// Recheck schema absence in the fallback statement itself. A migration between
// the failed lookup and the fallback must not hide the new denial source.
const beforeHiddenGames = projectionFenceSql + ") AND NOT EXISTS (SELECT 1 FROM pragma_table_info('source_hidden_game'))";

async function readProjectionFence(visibility, certificate, first, second) {
  try {
    return await visibility.prepare(withHiddenGames).bind(certificate, first, second).first();
  } catch (error) {
    if (!/\bno such table:\s*(?:main\.)?source_hidden_game\b/i.test(error?.message ?? '')) throw error;
    return visibility.prepare(beforeHiddenGames).bind(certificate, first, second).first();
  }
}

const publishedIgdb = `CASE WHEN g.detail->>'igdb_id'=g.detail->>'$.published_igdb.id'
    AND g.detail->>'igdb_rating'=g.detail->>'$.published_igdb.rating'
    AND g.detail->>'critic_score'=g.detail->>'igdb_rating' AND g.detail->>'rawg_metacritic' IS NULL
    THEN json(g.detail->'published_igdb') END`;
const publishedCover = `CASE WHEN g.detail->>'steam_app_id'=g.detail->>'$.published_metadata.cover_image.id'
    AND g.detail->>'cover_image'=g.detail->>'$.published_metadata.cover_image.value'
    THEN json(g.detail->'$.published_metadata.cover_image') END`;
const searchSql = `WITH hits AS MATERIALIZED (SELECT rowid AS ordinal FROM search_text WHERE search_text MATCH ? ORDER BY rowid LIMIT 76),
  ordered AS MATERIALIZED (SELECT g.id, g.slug, ROW_NUMBER() OVER(
    ORDER BY CASE WHEN g.title_key=? THEN 0 WHEN instr(g.title_key,?)>0 THEN 1 ELSE 2 END, hits.ordinal) AS position
    FROM hits JOIN search_source s ON s.ordinal=hits.ordinal JOIN game g ON g.id=s.evidence->>'id'
    WHERE g.id NOT IN (SELECT value FROM json_each(?))),
  visible AS (SELECT id, slug, position FROM ordered ORDER BY position LIMIT 25 OFFSET ?)
  SELECT (SELECT count(*) FROM hits) AS candidates,(SELECT count(*) FROM ordered) AS total,
    json_group_array(json_object('id',g.id,'slug',g.slug,'publishedIgdb',${publishedIgdb},
      'publishedCover',${publishedCover}) ORDER BY visible.position) AS identities
  FROM visible JOIN game g ON g.id=visible.id`;

const comparisonSql = `SELECT json_group_array(json_object('id',g.id,'slug',g.slug,'publishedIgdb',${publishedIgdb},
    'publishedMetadata',json(g.detail->'published_metadata'))) AS identities
  FROM game g WHERE g.slug IN (?,?)`;

const activitySql = `SELECT g.id,g.slug,p.provider_app_id AS steamAppId,p.recorded_at AS observedAt,p.player_count AS count
  FROM game g JOIN hosted_player_latest p ON p.game_id=g.id AND p.provider_app_id=CAST(g.detail->>'steam_app_id' AS INTEGER)
  WHERE g.slug=?`;

const discoveryIdentities = `json_object('id',g.id,'slug',g.slug,'rank',hits.rank,
  'publishedIgdb',${publishedIgdb},'publishedCover',${publishedCover})`;
const discoveryFence = `SELECT (SELECT json_group_array(target.value) FROM json_each(?) target
    WHERE (SELECT action FROM visibility_command WHERE game_id=target.value AND source_revision IS NOT NULL
      ORDER BY source_revision DESC LIMIT 1) IS NOT 'withdraw'
    AND NOT EXISTS (SELECT 1 FROM source_deleted_game WHERE game_id=target.value)
    AND NOT EXISTS (SELECT 1 FROM source_hidden_game WHERE game_id=target.value)
  ) AS permitted ${certifiedVisibility} AND e.active_generation=?`;
const browseRelease = `FROM browse_release WHERE slot=1 AND certificate=? AND observed_at<=? AND expires_at>?`;
const discoveryRelease = `SELECT generation,certificate,expires_at, modes->>'_chartBlocks' AS chartBlocks
  ,CASE WHEN ? IS NOT NULL THEN modes->>'_modeRevision' END AS modeRevision
  ${browseRelease}
  AND (? IS NULL OR EXISTS (SELECT 1 FROM facet WHERE kind='discovery-ready' AND key='review-counts-v1' AND rank=0))
  AND (? IS NULL OR EXISTS (SELECT 1 FROM facet WHERE kind='discovery-ready' AND key=? AND rank=0))
  AND (? IS NULL OR EXISTS (SELECT 1 FROM facet WHERE kind='discovery-ready' AND key=? AND rank=0))`;

export async function readCompactLookup(env, request, expected, grant, clock = Date.now) {
  const meter = { rows: 0 };
  const visibility = admittedCatalogue(env.VISIBILITY, grant, meter);
  const catalogue = admittedCatalogue(env.CATALOGUE, grant, meter);
  const search = request.kind === 'search';
  const discovery = request.kind === 'discovery';
  if (discovery && grant.hold < discoveryReadBound) return null;
  const needsDenied = search || request.chart === 'verdict-250';
  const vista = await visibility.prepare(needsDenied ? searchVisibilitySql : projectionVisibilitySql).bind().first();
  if (!digest.test(vista?.certificate ?? '') ||
      (request.expectedCertificate && vista.certificate !== request.expectedCertificate) ||
      (needsDenied && (typeof vista.denied !== 'string' || JSON.parse(vista.denied).length > 64))) return null;
  const releaseArgs = [vista.certificate, clock(), clock()];
  const release = discovery
    ? await catalogue.prepare(discoveryRelease).bind(request.mode, ...releaseArgs, request.floor,
      request.chart ?? null, request.chart ? request.chart + '-v2' : null, request.mode, request.mode && request.mode + '-v1').first()
    : await catalogue.prepare(`SELECT generation,certificate,expires_at ${browseRelease}`).bind(...releaseArgs).first();
  if (!digest.test(release?.generation ?? '') || release.modeRevision != null && !digest.test(release.modeRevision)) return null;
  // A continuation belongs to one ranking and one set of filters. A rank
  // from the score order has no meaning in a review-volume posting.
  // A packed release must name its immutable table in both the published
  // Browse generation and the Worker binding. Never silently use empty facets.
  const packed = discovery && request.chart && request.chart !== 'verdict-250' &&
    (release.chartBlocks != null || env.CATALOGUE_CHART_BINDING != null);
  if (packed && (!digest.test(release.chartBlocks ?? '') ||
      env.CATALOGUE_CHART_BINDING !== [vista.certificate,release.generation,release.chartBlocks].join(':'))) return null;
  const revision = discovery
    ? JSON.stringify([release.modeRevision ?? '', request.filters, request.advanced, ...(packed ? [release.chartBlocks] : [])])
    : release.modeRevision;
  const lookupGeneration = revision
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(release.generation + revision))), byte => byte.toString(16).padStart(2, '0')).join('')
    : release.generation;
  if (expected && expected !== lookupGeneration) return null;
  if (discovery && (request.generation && request.generation !== lookupGeneration ||
      grant.hold - meter.rows < discoveryReadBound)) return null;
  let query;
  if (request.kind === 'activity') query = catalogue.prepare(activitySql).bind(request.slug);
  else if (request.kind === 'compare') query = catalogue.prepare(comparisonSql).bind(request.g1, request.g2);
  else if (discovery) {
    const scoped = { ...request, denied: vista.denied };
    const { sql, params } = packed
      ? packedDiscoveryQuery(scoped, discoveryIdentities, 'isolated_chart_' + release.chartBlocks)
      : discoveryBrowseQuery(scoped, discoveryIdentities);
    query = catalogue.prepare(sql).bind(...params);
  }
  else query = catalogue.prepare(searchSql).bind(catalogueSearchMatch(request), request.query, request.query, vista.denied,
    (request.page - 1) * pageSize);
  const result = await query.all();
  if (!result.success) return null;
  const withinLease = () => clock() < Math.min(grant.deadline, release.expires_at);
  const permitsProjection = async (first, second = first) => {
    // Check the exact identities after the catalogue read, against the same
    // certificate. A pending command or certificate change blocks the reply.
    const fence = await readProjectionFence(visibility, vista.certificate, first, second);
    return fence?.permitted === 1 && withinLease();
  };
  const projection = result.results[0];
  if (discovery) {
    if (!projection || projection.generation !== release.generation ||
      projection.modeRevision !== (release.modeRevision ?? null) || !withinLease()) return null;
    const ids = JSON.parse(projection.identities).map(({ id }) => id);
    if (ids.length > 26 || grant.hold - meter.rows < 160) return null;
    const fence = await visibility.prepare(discoveryFence).bind(JSON.stringify(ids), vista.certificate).first();
    if (typeof fence?.permitted !== 'string' || !withinLease()) return null;
    return { release: { ...release, generation: lookupGeneration },
      data: discoveryBrowsePage(projection, request, lookupGeneration, new Set(JSON.parse(fence.permitted))) };
  }
  if (request.kind === 'activity') {
    const observed = Date.parse(projection?.observedAt ?? '');
    return projection && !isLegacySharedSteamListing(projection.slug, projection.steamAppId) &&
      Number.isSafeInteger(projection.count) && projection.count >= 0 &&
      Number.isSafeInteger(projection.steamAppId) && projection.steamAppId > 0 && observed <= clock() &&
      observed > clock() - 8 * 3_600_000 && await permitsProjection(projection.id) ? { release, data: projection } : null;
  }
  const identities = JSON.parse(projection?.identities ?? '[]');
  if (request.kind === 'search' && (!projection?.total || projection.candidates > searchLimit)) return null;
  if (request.kind === 'compare') {
    const game1 = identities.find(row => row.slug === request.g1);
    const game2 = identities.find(row => row.slug === request.g2);
    return game1 && game2 && await permitsProjection(game1.id, game2.id)
      ? { release, data: { game1, game2 } } : null;
  }
  if (!await visibilityPermitsServing(visibility, vista.certificate, vista.certificate) || !withinLease()) return null;
  const offset = (request.page - 1) * pageSize;
  return { release, data: { items: identities, total: projection.total, page: request.page,
    pageSize, hasMore: offset + pageSize < projection.total, totalIsExact: true } };
}
