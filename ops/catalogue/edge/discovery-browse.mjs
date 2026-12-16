import { chartFields, chartFilters, validChartFilters, companyKey } from '../../../src/lib/utils/chart-filters.mjs';
import { SEARCH_GENRE_OPTIONS } from '../../../src/lib/utils/search-genres.mjs';

const pageSize = 25;
// Chart intersections also resolve the canonical game rank per candidate.
const windowSize = filters => filters[0][0] === 'chart' && filters.length > 3 ? 32 : 64;
const charts = new Set(['highest-rated','most-reviewed','hidden-gems']);
const platforms = new Set(['PC', 'PlayStation 5', 'PlayStation 4', 'Xbox Series X|S', 'Xbox One',
  'Nintendo Switch', 'Nintendo Switch 2', 'macOS', 'Linux']);
const platformFamilies = new Map([
  ['PlayStation 5', 'PlayStation 4'],
  ['Xbox Series X|S', 'Xbox One'],
  ['Nintendo Switch', 'Nintendo Switch 2'],
]);
const monetizations = new Set(['Free', 'Paid', 'Free with IAP', 'Free with Ads', 'Subscription', 'Unknown']);
const cursorPattern = /^([a-f0-9]{64})\.([1-9]\d{0,15})$/;

export function isDiscoveryBrowse(params) {
  return params.get('sort') === 'verdict-250' || chartFields.some(key => params.has(key)) || params.has('minReviews') || params.has('mode') || params.has('after') || params.get('sort') === 'catalogue-rank' || charts.has(params.get('sort'));
}

export function parseDiscoveryBrowse(params) {
  const floor = params.get('minReviews');
  const mode = params.get('mode');
  const after = params.get('after');
  const cursor = cursorPattern.exec(after ?? '');
  const rank = Number(cursor?.[2] ?? 0);
  const page = Number(params.get('page') ?? '1');
  const platform = params.get('platform') ?? 'All';
  const monetization = params.get('monetization') ?? 'All';
  const genre = params.get('genre') ?? '';
  const year = params.get('year') ?? '';
  if (params.get('sort') === 'verdict-250') {
    if ([...params.keys()].some(key => !['page','sort','platform'].includes(key) || params.getAll(key).length !== 1)
      || !/^(?:[1-9]|1[0-3])$/.test(params.get('page') ?? '1')
      || !(platforms.has(platform) || ['Android','iOS','All'].includes(platform))) return null;
    const key = platform === 'All' ? 'verdict-250' : 'verdict-250-' + platform;
    return { kind: 'discovery', chart: 'verdict-250', filters: [['chart', key]], page, floor: null, mode: null };
  }
  const chart = charts.has(params.get('sort')) ? params.get('sort') : null;
  if (params.get('q') || params.has('activity') || (!chart && params.get('sort') !== 'catalogue-rank') ||
      (!chart && !floor && !mode) || (floor !== null && !['100', '1000', '10000'].includes(floor)) ||
      (mode !== null && !['co-op', 'multiplayer'].includes(mode)) ||
      (after !== null && !cursor) || !Number.isSafeInteger(rank) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10_000 || Boolean(cursor) !== (page > 1) ||
      (platform !== 'All' && !platforms.has(platform)) || (monetization !== 'All' && !monetizations.has(monetization)) ||
      (year && !/^\d{4}$/.test(year)) || (genre && !SEARCH_GENRE_OPTIONS.includes(genre))) return null;

  const advanced = chartFilters(Object.fromEntries(params));
  if (Object.keys(advanced).length && (!chart || !validChartFilters(advanced, year))) return null;
  const singleYear = year || (advanced.fromYear === advanced.toYear ? advanced.fromYear : undefined);
  const filters = [];
  const company = advanced.developer ? 'developer' : advanced.publisher ? 'publisher' : null;
  if (chart) filters.push(['chart', company ? chart+'-'+company+'-'+companyKey(advanced[company]) :
    singleYear ? chart+'-'+singleYear : chart]);
  if (company && year) filters.push(['year', year]);
  // Sparse price classes are often empty. Prove absence by seeking the
  // exact posting instead of traversing years of unrelated records.
  const sparsePrice = !['All','Free','Paid'].includes(monetization);
  if (sparsePrice) filters.push(['monetization',monetization.toLowerCase()]);
  // Verified modes have the smallest coverage. Start there so a rare match
  // does not require walking a year of unrelated releases. Every posting
  // uses the same global rank, including cursors issued before this change.
  if (mode) filters.push(['mode', mode]);
  if (year && !chart) filters.push(['year', year]);
  // The lead is a single key. A platform family needs the IN predicate below.
  const exactConsole = ['Nintendo Switch 2', 'PlayStation 4', 'Xbox One', 'macOS', 'Linux'].includes(platform);
  if (exactConsole) filters.push(['platform', platform.toLowerCase()]);
  if (genre) filters.push(['genre', genre.toLowerCase()]);
  if (floor) filters.push(['min-reviews', floor]);
  if (platform !== 'All' && !exactConsole) {
    const member = platformFamilies.get(platform);
    filters.push(['platform', platform.toLowerCase(), ...(member ? [member.toLowerCase()] : [])]);
  }
  if (!sparsePrice && monetization !== 'All') filters.push(['monetization', monetization.toLowerCase()]);
  return { kind: 'discovery', generation: cursor?.[1], rank, page, floor, mode, filters, chart, advanced };
}

export function discoveryBrowseQuery({ filters: [lead, ...others], rank, mode, advanced = {}, chart, page, denied }, identitySql) {
  if (chart === 'verdict-250') {
    // Keep absolute ranks even when a withdrawal removes a row before pagination.
    const visible = "kind='chart' AND key=? AND rank BETWEEN 1 AND 250 AND game_id NOT IN (SELECT value FROM json_each(?))";
    return {
      sql: `WITH pool AS MATERIALIZED (
          SELECT json_group_array(json_array(game_id,rank)) AS entries FROM
            (SELECT game_id,rank FROM facet WHERE ${visible} ORDER BY rank)
        ), hits AS MATERIALIZED (
          SELECT json_extract(entries,'$[' || n || '][0]') AS game_id,
            json_extract(entries,'$[' || n || '][1]') AS rank
          FROM pool, (SELECT CAST(? AS INTEGER) + CAST(value AS INTEGER) AS n
            FROM json_each('[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19]'))
          WHERE n < json_array_length(entries)
        )
        SELECT (SELECT json_array_length(entries) FROM pool) AS total,
          (SELECT generation FROM browse_release WHERE slot=1) AS generation, NULL AS modeRevision,
          json_group_array(${identitySql} ORDER BY hits.rank) AS identities
        FROM hits CROSS JOIN game g ON g.id=hits.game_id`,
      params: [lead[1], denied, (page - 1) * 20],
    };
  }
  // Chart order and catalogue rank are separate key spaces. Resolve only
  // the bounded candidate window before probing canonical facet keys.
  const predicates = [];
  const values = [];
  for (const [field, sql] of [
    ['fromYear', "(base.facets->>'$.year[0]') >= ?"],
    ['toYear', "(base.facets->>'$.year[0]') <= ?"],
    ['minScore', "(base.card->>'$.verdict_score') >= ?"],
  ]) if (advanced[field]) {
    predicates.push(sql);
    values.push(field === 'minScore' ? Number(advanced[field]) : advanced[field]);
  }
  if (advanced.developer && advanced.publisher) {
    predicates.push('base.publisher_key = ?');
    values.push(companyKey(advanced.publisher));
  }
  const chartFilters = lead[0] === 'chart' && (others.length || predicates.length);
  const scanSize = windowSize([lead, ...others]);
  return {
    sql: `WITH candidates AS MATERIALIZED (SELECT rank, game_id FROM facet
                WHERE kind=? AND key=? AND rank>? ORDER BY rank LIMIT ${scanSize + 1}),
              hits AS MATERIALIZED (SELECT c.rank, c.game_id FROM candidates c
                ${chartFilters ? 'CROSS JOIN game base ON base.id=c.game_id' : ''}
                WHERE c.rank <= coalesce((SELECT rank FROM candidates ORDER BY rank LIMIT 1 OFFSET ${scanSize - 1}), c.rank)
                ${predicates.map(sql => 'AND ' + sql).join(' ')}
                ${others.map(([, ...keys]) => `AND EXISTS (SELECT 1 FROM facet f
                  WHERE f.kind=? AND f.key ${keys.length === 1 ? '= ?' : 'IN (?, ?)'} AND f.rank=${chartFilters ? 'base' : 'c'}.rank)`).join(' ')}
                ORDER BY c.rank LIMIT ${pageSize + 1})
            SELECT (SELECT count(*) FROM candidates) AS scanned,
              (SELECT rank FROM candidates ORDER BY rank LIMIT 1 OFFSET ${scanSize - 1}) AS through,
              (SELECT generation FROM browse_release WHERE slot=1) AS generation,
              CASE WHEN ? IS NOT NULL THEN (SELECT modes->>'_modeRevision' FROM browse_release WHERE slot=1) END AS modeRevision,
              json_group_array(${identitySql} ORDER BY hits.rank) AS identities
            FROM hits CROSS JOIN game g ON g.id=hits.game_id`,
    params: [...lead, rank, ...values, ...others.flat(), mode ?? null],
  };
}

export function discoveryBrowsePage(result, request, generation, permittedIds) {
  const scanSize = windowSize(request.filters);
  const identities = JSON.parse(result.identities);
  if (request.chart === 'verdict-250') {
    if (identities.some(item => !permittedIds.has(item.id))) throw new Error('Ranking visibility changed');
    return { items: identities, total: result.total, page: request.page, pageSize: 20,
      totalIsExact: true, hasMore: request.page * 20 < result.total };
  }
  const last = identities[pageSize - 1]?.rank;
  const next = identities.length > pageSize ? last : result.scanned > scanSize ? result.through : null;
  const nextCursor = next && request.page < 10_000 ? `${generation}.${next}` : undefined;
  const items = identities.slice(0, pageSize).filter(item => permittedIds.has(item.id))
    .map(({ id, slug, publishedIgdb, publishedCover }) => ({ id, slug, publishedIgdb, publishedCover }));
  return { items, total: items.length, page: request.page, pageSize, hasMore: Boolean(nextCursor), totalIsExact: false,
    ...(nextCursor && { nextCursor }) };
}

// The lead covers at most 65 index entries, each additional predicate is
// one exact-key probe per candidate (two for platform families), and game plus
// visibility lookups cover at most 26 hits. Include headroom for D1 metering.
export const discoveryReadBound = 800;
