import assert from 'node:assert/strict';
import { catalogueRows, placeholders, statements } from '../database/catalogue-d1.mjs';
import { createSearchSource, searchSourceInsert } from '../database/search-source-index.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
// Bound the table, unique-index and FTS work with room to meter a segment merge.
const writeHold = 256;

export function planDiscoveryIndexes(record, highRank, highOrdinal) {
  assert.ok(uuid.test(record.id) && slug.test(record.slug) && !record.is_adult && record.explore_primary_safe !== false &&
    (record.score ?? 0) === 0 && !record.verdict_score && (record.review_count ?? 0) === 0 &&
    ['genres', 'tags', 'platforms'].every(field => Array.isArray(record[field]) && record[field].length <= 16) &&
    Number.isSafeInteger(highRank) && Number.isSafeInteger(highOrdinal) && highRank >= 0 && highOrdinal >= 0,
  'New discovery rows require a public identity without an invented rank');
  const row = [...catalogueRows([record], [[record.id, highRank + 1]])][0];
  const search = createSearchSource([record], undefined, [[record.id, highOrdinal + 1]]);
  const artifact = { ...row, source: search.source[0], texts: search.texts[0] };
  return { ...artifact, digest: migrationDigest(artifact) };
}

export async function publishDiscoveryIndexes({ db, planned, generation, hold, readVisibility, clock = Date.now }) {
  const { digest, game, facets, search, source, texts } = planned;
  const [id, canonical, title, , , , rank, , gameJson] = game;
  assert.ok(sha.test(generation) && digest === migrationDigest({ game, facets, search, source, texts }) &&
    planDiscoveryIndexes(JSON.parse(gameJson), rank - 1, source[0] - 1).digest === digest &&
    typeof title === 'string' && title.length > 0 && facets.length <= 40,
  'The discovery index plan differs from the signed public projection');
  const admitted = async () => {
    const state = await readVisibility();
    assert.ok(state.generation === generation && state.pending === 0 && !state.denied.includes(id),
      'Discovery index work requires its accepted visibility certificate');
  };
  const verify = async () => {
    const row = await db.prepare(`SELECT g.id,g.slug,g.detail,s.evidence,
        (SELECT count(*) FROM facet f WHERE f.rank=g.rank AND f.game_id=g.id) AS facets,
        (SELECT count(*) FROM game_search WHERE game_search.rowid=g.rank AND game_search MATCH ?) AS catalogue_hits,
        (SELECT count(*) FROM search_text WHERE search_text.rowid=s.ordinal AND search_text MATCH ?) AS search_hits
      FROM game g LEFT JOIN search_source s ON s.ordinal=? WHERE g.id=? OR g.slug=?`)
      .bind('title_key : ' + phrase(search[1]), 'title : ' + phrase(texts[1]), source[0], id, canonical).first();
    if (!row) return false;
    assert.ok(row.id === id && row.slug === canonical && row.detail === gameJson && row.evidence === source[1] &&
      row.facets === facets.length && row.catalogue_hits === 1 && row.search_hits === 1,
    'The new game or its indexes conflict with a persisted identity');
    return true;
  };
  await admitted();
  if (await verify()) return { outcome: 'discovery-indexes-already-persisted', digest };
  const batchSha256 = migrationDigest({ purpose: 'publish-discovery-indexes', generation, digest });
  const permit = await hold({ batchSha256, writes: writeHold });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === writeHold && clock() < permit.deadline,
    'The discovery index write hold is unavailable');
  await admitted();
  assert.ok(clock() < permit.deadline, 'Discovery index write hold expired');
  const values = (sql, row) => db.prepare(`${sql} ${placeholders(row)}`).bind(...row);
  let metered;
  try {
    const results = await db.batch([
      values(statements.game, game), values(statements.search, search),
      ...facets.map(row => values(statements.facets, row)),
      db.prepare(searchSourceInsert.source).bind(...source), db.prepare(searchSourceInsert.texts).bind(...texts),
    ]);
    metered = results.reduce((sum, item) => sum + item.meta.rows_written, 0);
  } catch {
    // An interrupted response may still have committed this exact D1 batch.
  }
  assert.ok((metered === undefined || Number.isSafeInteger(metered) && metered <= writeHold) && await verify(),
    'Discovery index persistence could not be certified inside its write hold');
  await admitted();
  return { outcome: 'discovery-indexes-persisted', digest, rowsWritten: metered };
}

function phrase(value) {
  assert.ok(Array.from(value).length >= 3 && value.length <= 160, 'Discovery must have a bounded indexable title');
  return '"' + value.replaceAll('"', '""') + '"';
}
