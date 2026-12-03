import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../edge/precomputed-browse-worker.mjs';
import { createSearchSource, searchSourceInsert, searchSourceSchema } from '../database/search-source-index.mjs';

test('bounded Search and Compare reject denied identities and refuse a withdrawn certificate', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const now = Date.parse('2026-12-03T13:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const statement of searchSourceSchema) sql.exec(statement);
  sql.exec(`CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT UNIQUE,title_key TEXT);
    CREATE TABLE browse_release(slot INTEGER PRIMARY KEY,generation TEXT,certificate TEXT,observed_at INTEGER,expires_at INTEGER);
    CREATE TABLE visibility_epoch(slot INTEGER PRIMARY KEY,active_generation TEXT,epoch INTEGER);
    CREATE TABLE visibility_certificate(generation TEXT,manifest_sha256 TEXT,epoch INTEGER);
    CREATE TABLE visibility_denied_games(game_id TEXT PRIMARY KEY);
    CREATE TABLE visibility_command(source_revision INTEGER);`);
  const games = ['Hades', 'Hades II', 'Hades Extra'].map((title, index) => ({ id: `id-${index}`, title, slug: title.toLowerCase().replaceAll(' ', '-'),
    genres: ['Action'], tags: [], developer: 'Supergiant', publisher: 'Supergiant', platforms: ['PC'], score: 90 + index }));
  const built = createSearchSource(games);
  for (const row of built.source) sql.prepare(searchSourceInsert.source).run(...row);
  for (const row of built.texts) sql.prepare(searchSourceInsert.texts).run(...row);
  for (const game of games) sql.prepare('INSERT INTO game VALUES (?,?,?)').run(game.id, game.slug, game.title.toLowerCase());
  const generation = 'd'.repeat(64);
  const certificate = 'c'.repeat(64);
  sql.prepare('INSERT INTO browse_release VALUES (1,?,?,?,?)').run(generation, certificate, now, now + 60000);
  sql.prepare('INSERT INTO visibility_epoch VALUES (1,?,0)').run(certificate);
  sql.prepare('INSERT INTO visibility_certificate VALUES (?,?,0)').run(certificate, certificate);
  sql.prepare('INSERT INTO visibility_denied_games VALUES (?)').run(games[2].id);
  const store = { prepare(query) { return { bind(...args) { return {
    first: async () => sql.prepare(query).get(...args),
    all: async () => ({ success: true, results: sql.prepare(query).all(...args), meta: { rows_read: 8 } }),
  }; } }; } };
  const origin = 'https://catalogue.example.workers.dev';
  const proof = 'b'.repeat(64);
  const rate = { limit: async () => ({ success: true }) };
  const env = { BROWSE_ROLLING: '1', CATALOGUE_INDEXED_LOOKUPS: '1', CATALOGUE_SERVICE_ORIGIN: origin,
    CATALOGUE: store, VISIBILITY: store, CATALOGUE_BURST: rate, CATALOGUE_CLIENT_BURST: rate, PROBE_KEY: proof,
    READ_ADMISSION: { getByName: () => ({ reserve: async (_key, start) => ({ ok: true, start, hold: 1000 }) }) } };
  const call = path => worker.fetch(new Request(origin + '/api/internal/' + path, { headers: { Authorization: 'Bearer ' + proof } }), env);
  const search = await call('catalogue?q=Hades&genre=Action&platform=PC&sort=relevance');
  assert.equal(search.headers.get('x-verdict-catalogue-generation'), generation);
  assert.deepEqual((await search.json()).data.items.map(row => row.slug), ['hades', 'hades-ii']);
  const compare = await call('compare?g1=hades-ii&g2=hades');
  assert.equal((await compare.json()).data.game1.id, games[1].id);
  assert.equal((await call('compare?g1=hades&g2=hades-extra')).status, 503);
  assert.equal((await call('catalogue?q=ha&sort=relevance')).status, 400);
  sql.exec('UPDATE visibility_epoch SET epoch=1');
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503);
});
