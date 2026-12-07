import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../edge/precomputed-browse-worker.mjs';
import { createSearchSource, searchSourceInsert, searchSourceSchema } from '../database/search-source-index.mjs';
import { admissionSchema, readLanes, readWindow, reserveLane } from '../edge/read-admission.mjs';

test('bounded Search, Compare and activity reject denied identities and refuse a withdrawn certificate', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const now = Date.parse('2026-12-03T13:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const statement of searchSourceSchema) sql.exec(statement);
  sql.exec(`CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT UNIQUE,title_key TEXT,detail TEXT);
    CREATE TABLE browse_release(slot INTEGER PRIMARY KEY,generation TEXT,certificate TEXT,observed_at INTEGER,expires_at INTEGER);
    CREATE TABLE visibility_epoch(slot INTEGER PRIMARY KEY,active_generation TEXT,epoch INTEGER);
    CREATE TABLE visibility_certificate(generation TEXT,manifest_sha256 TEXT,epoch INTEGER);
    CREATE TABLE visibility_denied_games(game_id TEXT PRIMARY KEY);
    CREATE TABLE visibility_command(source_revision INTEGER);
    CREATE TABLE hosted_player_latest(game_id TEXT PRIMARY KEY,provider_app_id INTEGER,recorded_at TEXT,player_count INTEGER);`);
  const games = ['Hades', 'Hades II', 'Hades Extra'].map((title, index) => ({ id: `id-${index}`, title, slug: title.toLowerCase().replaceAll(' ', '-'),
    genres: ['Action'], tags: [], developer: 'Supergiant', publisher: 'Supergiant', platforms: ['PC'], score: 90 + index }));
  const built = createSearchSource(games);
  for (const row of built.source) sql.prepare(searchSourceInsert.source).run(...row);
  for (const row of built.texts) sql.prepare(searchSourceInsert.texts).run(...row);
  for (const game of games) sql.prepare('INSERT INTO game VALUES (?,?,?,?)').run(game.id, game.slug, game.title.toLowerCase(), '{"steam_app_id":42}');
  const observedAtMs = now - 1000;
  const rating = { id: 124, rating: 81, observedAt: observedAtMs };
  const metadata = { steam_review_summary: { id: 42, observedAt: observedAtMs, value: { total: 55902 } },
    cover_image: { id: 42, observedAt: observedAtMs,
      value: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/42/library_600x900_2x.jpg' } };
  sql.prepare("UPDATE game SET detail=? WHERE id=?").run(JSON.stringify({ steam_app_id: 42, igdb_id: 124,
    igdb_rating: 81, critic_score: 81, published_igdb: rating, published_metadata: metadata,
    cover_image: metadata.cover_image.value }), games[0].id);
  const generation = 'd'.repeat(64);
  const certificate = 'c'.repeat(64);
  sql.prepare('INSERT INTO browse_release VALUES (1,?,?,?,?)').run(generation, certificate, now, now + 60000);
  sql.prepare('INSERT INTO visibility_epoch VALUES (1,?,0)').run(certificate);
  sql.prepare('INSERT INTO visibility_certificate VALUES (?,?,0)').run(certificate, certificate);
  sql.prepare('INSERT INTO visibility_denied_games VALUES (?)').run(games[2].id);
  let rowsRead = 8;
  let afterProjection;
  let legacyAdmission = false;
  const store = { prepare(query) { return { bind(...args) { return {
    all: async () => {
      const results = sql.prepare(query).all(...args);
      if (query.includes("'publishedMetadata'")) afterProjection?.();
      return { success: true, results, meta: { rows_read: rowsRead } };
    },
  }; } }; } };
  const origin = 'https://catalogue.example.workers.dev';
  const proof = 'b'.repeat(64);
  const rate = { limit: async () => ({ success: true }) };
  const closed = new Set();
  const env = { BROWSE_ROLLING: '1', CATALOGUE_INDEXED_LOOKUPS: '1', CATALOGUE_PLAYER_ACTIVITY: '1', CATALOGUE_SERVICE_ORIGIN: origin,
    CATALOGUE: store, VISIBILITY: store, CATALOGUE_BURST: rate, CATALOGUE_CLIENT_BURST: rate, PROBE_KEY: proof,
    READ_ADMISSION: { getByName: name => ({
      reserve: async (lane, start) => {
        assert.equal(name, 'catalogue-r4-' + lane);
        return { ok: !closed.has(lane), start, hold: legacyAdmission && lane === 'projection' ? 120 : readLanes[lane].hold };
      },
      close: async () => { closed.add(name.replace('catalogue-r4-', '')); },
    }) } };
  const call = path => worker.fetch(new Request(origin + '/api/internal/' + path, { headers: { Authorization: 'Bearer ' + proof } }), env);
  const search = await call('catalogue?q=Hades&genre=Action&platform=PC&sort=relevance');
  assert.equal(search.headers.get('x-verdict-catalogue-generation'), generation);
  const searchItems = (await search.json()).data.items;
  assert.deepEqual(searchItems.map(row => row.slug), ['hades', 'hades-ii']);
  assert.deepEqual(searchItems[0].publishedIgdb, rating);
  assert.deepEqual(searchItems[0].publishedCover, metadata.cover_image);
  assert.equal(searchItems[0].publishedMetadata, undefined);
  closed.add('relevance');
  assert.equal((await call('catalogue?q=Hades&sort=relevance')).status, 503);
  const compare = await call('compare?g1=hades-ii&g2=hades');
  const compared = (await compare.json()).data;
  assert.equal(compared.game1.id, games[1].id);
  assert.equal(compared.game1.publishedIgdb, null);
  assert.deepEqual(compared.game2.publishedIgdb, rating);
  assert.deepEqual(compared.game2.publishedMetadata, metadata);
  assert.equal(compare.headers.get('x-verdict-catalogue-certificate'), certificate);
  for (let i = 0; i < 65; i++) sql.prepare('INSERT INTO visibility_denied_games VALUES (?)').run(`other-${i}`);
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 200);
  assert.equal((await call('compare?g1=hades&g2=hades-extra')).status, 503);
  afterProjection = () => sql.prepare('INSERT INTO visibility_command VALUES (NULL)').run();
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'A pending command during the lookup blocks the certified response');
  afterProjection = undefined;
  sql.exec('DELETE FROM visibility_command');
  assert.equal((await call('catalogue?q=ha&sort=relevance')).status, 400);
  const observedAt = new Date(now - 1000).toISOString();
  const insertActivity = sql.prepare('INSERT INTO hosted_player_latest VALUES (?,?,?,?)');
  for (const game of games) insertActivity.run(game.id, game.slug === 'hades-ii' ? 41 : 42, observedAt, 0);
  const activity = await call('activity?slug=hades');
  assert.equal(activity.status, 200);
  assert.deepEqual((await activity.json()).data, { id: games[0].id, slug: 'hades', steamAppId: 42, observedAt, count: 0 });
  assert.equal((await call('activity?slug=hades-ii')).status, 503);
  assert.equal((await call('activity?slug=hades-extra')).status, 503);
  legacyAdmission = true;
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 200, 'The reader can precede the admission object deployment');
  rowsRead = 9;
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'Visibility and catalogue work share one measured hold');
  assert.ok(closed.has('projection'));
  legacyAdmission = false;
  closed.delete('projection');
  rowsRead = 8;
  sql.exec('UPDATE visibility_epoch SET epoch=1');
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503);
  assert.equal((await call('activity?slug=hades')).status, 503);
});

test('projection admission retains exhausted production holds and fits 1125 clean-day lookups in 36000 rows', t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(admissionSchema);
  const sql = { exec: (statement, ...params) => ({ toArray: () => sqlite.prepare(statement).all(...params) }) };
  const now = Date.parse('2026-12-07T10:55:00Z');
  const { start } = readWindow(now);
  sqlite.prepare('INSERT INTO admission VALUES (1,?, ?, 36000, 300, 0)').run('projection', start);
  assert.deepEqual(reserveLane(sql, 'projection', start, now), { ok: false });
  const nextDay = start + 86_400_000;
  for (let i = 0; i < 1125; i++) {
    assert.deepEqual(reserveLane(sql, 'projection', nextDay, nextDay), { ok: true, start: nextDay, hold: 32 });
  }
  assert.deepEqual(reserveLane(sql, 'projection', nextDay, nextDay), { ok: false });
  assert.deepEqual({ ...sqlite.prepare('SELECT permits,held FROM admission').get() }, { permits: 1125, held: 36000 });
});
