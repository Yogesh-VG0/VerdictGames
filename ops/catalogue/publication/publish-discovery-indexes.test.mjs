import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { schema, insertRankIndex } from '../database/catalogue-d1.mjs';
import { searchSourceSchema } from '../database/search-source-index.mjs';
import { planDiscoveryIndexes, publishDiscoveryIndexes } from './publish-discovery-indexes.mjs';

const id = '00000000-0000-4000-8000-000000000020';
const generation = 'a'.repeat(64);
const game = { id, slug: 'new-release', title: 'New Release', developer: 'Fixture Studio', publisher: 'Fixture Publisher',
  cover_image: 'https://example.com/fixture.webp', genres: ['Action'], platforms: ['PC'], tags: [], review_count: 0,
  verdict_score: null, score: 0, release_date: '2026-12-03', monetization: 'Paid', release_status: 'released' };

test('indexes a certified new game exactly once and keeps denied or unaccepted identities out', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const ddl of [...schema, insertRankIndex, ...searchSourceSchema]) sqlite.exec(ddl);
  let written = 0;
  const db = { prepare(sql) { return { bind(...params) { return {
    first: async () => sqlite.prepare(sql).get(...params),
    run: () => ({ meta: { rows_written: sqlite.prepare(sql).run(...params).changes } }),
  }; } }; }, async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.run());
      sqlite.exec('COMMIT');
      written += results.reduce((sum, row) => sum + row.meta.rows_written, 0);
      return results;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };

  const planned = planDiscoveryIndexes(game, 1000, 3000);
  const attempt = { planned, db, generation,
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: Date.now() + 1000 }),
    readVisibility: async () => ({ generation, pending: 0, denied: [] }) };
  await assert.rejects(publishDiscoveryIndexes({ ...attempt,
    readVisibility: async () => ({ generation, pending: 0, denied: [id] }) }), /visibility certificate/);
  assert.equal(written, 0);
  const outcome = await publishDiscoveryIndexes(attempt);
  assert.equal(outcome.outcome, 'discovery-indexes-persisted');
  assert.equal(sqlite.prepare('SELECT rank FROM game WHERE id=?').get(id).rank, 1001);
  assert.equal(sqlite.prepare('SELECT ordinal FROM search_source').get().ordinal, 3001);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM facet WHERE kind='browse'").get().n, 1);
  assert.equal((await publishDiscoveryIndexes(attempt)).outcome, 'discovery-indexes-already-persisted');
  assert.equal(written, outcome.rowsWritten);
  await assert.rejects(publishDiscoveryIndexes({ ...attempt, planned: { ...planned, digest: '9'.repeat(64) } }), /signed public projection/);
});
