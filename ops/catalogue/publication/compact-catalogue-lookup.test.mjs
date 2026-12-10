import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../edge/precomputed-browse-worker.mjs';
import { createSearchSource, searchSourceInsert, searchSourceSchema } from '../database/search-source-index.mjs';
import { acceptanceAdmissionSchema, admissionSchema, canBookProjectionAcceptance, readLanes, readWindow, reserveLane,
  reserveProjectionAcceptance, spendProjectionAcceptance } from '../edge/read-admission.mjs';
const loadLedgerSql = name => readFileSync(new URL('../database/' + name, import.meta.url), 'utf8');

test('bounded Search, Compare and activity reject denied identities and refuse a withdrawn certificate', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const now = Date.parse('2026-12-03T13:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const statement of searchSourceSchema) sql.exec(statement);
  sql.exec(loadLedgerSql('withdrawal-ledger.sql'));
  sql.exec(loadLedgerSql('source-mutation-barrier.sql'));
  sql.exec(`CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT UNIQUE,title_key TEXT,detail TEXT);
    CREATE TABLE browse_release(slot INTEGER PRIMARY KEY,generation TEXT,certificate TEXT,observed_at INTEGER,expires_at INTEGER);
    CREATE TABLE hosted_player_latest(game_id TEXT PRIMARY KEY,provider_app_id INTEGER,recorded_at TEXT,player_count INTEGER);`);
  const games = ['Hades', 'Hades II', 'Hades Extra', 'Transistor'].map((title, index) => ({ id: `aa000000-0000-4000-8000-00000000000${index}`, title, slug: title.toLowerCase().replaceAll(' ', '-'),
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
  sql.exec("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES ('seed',printf('%064d',0)); UPDATE source_mutation_barrier SET outcome='committed',source_xid='1',receipt_sha256='fixture',deleted_games_json='[]'");
  const denied = sql.prepare("INSERT INTO source_deleted_game VALUES (?,?,'seed')");
  denied.run(games[2].id, games[2].slug);
  function certify() {
    const { epoch } = sql.prepare('SELECT epoch FROM visibility_epoch WHERE slot=1').get();
    const active = epoch.toString(16).padStart(64, 'c');
    sql.prepare('INSERT INTO visibility_certificate VALUES (?,?,?)').run(active, active, epoch);
    sql.prepare('UPDATE visibility_epoch SET active_generation=? WHERE slot=1').run(active);
    sql.prepare('UPDATE browse_release SET certificate=? WHERE slot=1').run(active);
    return active;
  }
  const certificate = certify();
  sql.prepare('INSERT INTO browse_release VALUES (1,?,?,?,?)').run(generation, certificate, now, now + 60000);
  const record = sql.prepare('INSERT INTO visibility_command VALUES (?,?,?,?,?,?,?)');
  let command = 0;
  const decide = (game, action, settled = true) => {
    command++;
    record.run('command-' + command, game.id, 'administrator', game.slug, action, command, settled ? command + 1 : null);
  };
  let rowsRead = 8;
  let afterProjection;
  let duringMigration;
  let legacyAdmission = false;
  const scopes = new Map();
  const store = { prepare(query) { return { bind(...args) { return {
    all: async () => {
      let results;
      try { results = sql.prepare(query).all(...args); }
      catch (error) {
        if (query.includes('FROM source_hidden_game')) duringMigration?.();
        throw error;
      }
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
      reserveAcceptance: async (id, scope) => {
        if (scopes.has(id)) return scopes.get(id) === scope;
        scopes.set(id, scope);
        return true;
      },
      canReserveAcceptance: async start => start === readWindow(now).start && scopes.size < 6,
      spendAcceptance: async (id, scope, start) => ({ ok: scopes.get(id) === scope, start, hold: 32 }),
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
  for (let i = 0; i < 65; i++) denied.run(`other-${i}`, `other-${i}`);
  for (let i = 0; i < 128; i++) {
    decide(games[0], 'withdraw');
    decide(games[0], 'restore');
  }
  certify();
  assert.equal(sql.prepare('SELECT 1 FROM visibility_denied_games WHERE game_id=?').get(games[0].id), undefined);
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 200);
  decide(games[0], 'withdraw');
  certify();
  assert.ok(sql.prepare('SELECT 1 FROM visibility_denied_games WHERE game_id=?').get(games[0].id));
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503);
  decide(games[0], 'restore');
  certify();
  assert.equal((await call('compare?g1=hades&g2=hades-extra')).status, 503);
  assert.equal((await call('compare?g1=hades&g2=unindexed-alias')).status, 503);
  afterProjection = () => decide(games[0], 'withdraw', false);
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'A pending command during the lookup blocks the certified response');
  afterProjection = undefined;
  sql.exec('DELETE FROM visibility_command WHERE source_revision IS NULL');
  certify();
  assert.equal((await call('catalogue?q=ha&sort=relevance')).status, 400);
  const observedAt = new Date(now - 1000).toISOString();
  const insertActivity = sql.prepare('INSERT INTO hosted_player_latest VALUES (?,?,?,?)');
  for (const game of games) insertActivity.run(game.id, game.slug === 'hades-ii' ? 41 : 42, observedAt, 0);
  const activity = await call('activity?slug=hades');
  assert.equal(activity.status, 200);
  assert.deepEqual((await activity.json()).data, { id: games[0].id, slug: 'hades', steamAppId: 42, observedAt, count: 0 });
  assert.equal((await call('activity?slug=hades-ii')).status, 503);
  assert.equal((await call('activity?slug=hades-extra')).status, 503);
  assert.equal((await call('activity?slug=unindexed-alias')).status, 503);
  const shadowkeep = 'ab000000-0000-4000-8000-000000000001';
  sql.prepare('INSERT INTO game VALUES (?,?,?,?)').run(shadowkeep, 'destiny-2-shadowkeep',
    'destiny 2 shadowkeep', '{"steam_app_id":1085660}');
  insertActivity.run(shadowkeep, 1085660, new Date(now - 1000).toISOString(), 12887);
  assert.equal((await call('activity?slug=destiny-2-shadowkeep')).status, 503);
  const reserveSource = id => sql.prepare('INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES (?,?)').run(id, 'a'.repeat(64));
  reserveSource('pending');
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503);
  assert.equal((await call('activity?slug=hades')).status, 503);
  assert.throws(certify, /Unresolved source mutation/);
  sql.exec("UPDATE source_mutation_barrier SET outcome='cancelled',source_xid='2',receipt_sha256='fixture',deleted_games_json='[]' WHERE command_id='pending'");
  certify();
  legacyAdmission = true;
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 200, 'The reader can precede the admission object deployment');
  rowsRead = 9;
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'Visibility and catalogue work share one measured hold');
  assert.ok(closed.has('projection'));
  legacyAdmission = false;
  closed.delete('projection');
  rowsRead = 8;
  // Use the exact sibling migration when rehearsing the combined release.
  const upgrade = process.env.VERDICT_WITHDRAWAL_VISIBILITY_SQL
    ? readFileSync(process.env.VERDICT_WITHDRAWAL_VISIBILITY_SQL, 'utf8')
    : "ALTER TABLE source_mutation_barrier ADD COLUMN hidden_games_json TEXT NOT NULL DEFAULT '[]';" +
      "CREATE TABLE source_hidden_game(game_id TEXT PRIMARY KEY NOT NULL, command_id TEXT NOT NULL);" +
      "CREATE TRIGGER source_mutation_record_hidden AFTER UPDATE OF outcome ON source_mutation_barrier " +
      "WHEN OLD.outcome IS NULL AND NEW.outcome='committed' BEGIN " +
      "INSERT INTO source_hidden_game SELECT value,NEW.command_id FROM json_each(NEW.hidden_games_json); END;";
  duringMigration = () => sql.exec(upgrade);
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'A migration racing the legacy statement fails closed');
  duringMigration = undefined;
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 200);
  const incumbent = sql.prepare('SELECT active_generation FROM visibility_epoch').get().active_generation;
  afterProjection = () => reserveSource('hide');
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503);
  afterProjection = undefined;
  sql.prepare("UPDATE source_mutation_barrier SET outcome='committed',source_xid='3',receipt_sha256='fixture',deleted_games_json='[]',hidden_games_json=? WHERE command_id='hide'")
    .run(JSON.stringify([games[0].id]));
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'The incumbent certificate is invalid');
  const successor = certify();
  assert.notEqual(successor, incumbent);
  if (process.env.VERDICT_WITHDRAWAL_VISIBILITY_SQL) {
    assert.ok(sql.prepare('SELECT 1 FROM visibility_denied_games WHERE game_id=?').get(games[0].id));
  }
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503, 'A stale catalogue row cannot expose the committed withdrawal');
  assert.equal((await call('activity?slug=hades')).status, 503);
  assert.equal((await call('compare?g1=hades-ii&g2=hades-ii')).status, 200);
  sql.prepare('UPDATE visibility_epoch SET active_generation=?').run(incumbent);
  assert.equal((await call('compare?g1=hades&g2=hades')).status, 503, 'Rollback cannot serve under the old certificate');
  sql.prepare('UPDATE visibility_epoch SET active_generation=?').run(successor);
  const published = new URL('/api/internal/publication-projection', origin);
  published.search = new URLSearchParams({ candidate: 'e'.repeat(64), active: incumbent, successor, slug: 'hades' });
  const protectedProof = 'f'.repeat(64);
  env.CATALOGUE_PUBLICATION_PROOF = protectedProof;
  const capacity = new URL(published.pathname, origin);
  const readCapacity = key => worker.fetch(new Request(capacity, { method: 'HEAD', headers: { Authorization: 'Bearer ' + key } }), env);
  assert.equal((await readCapacity(proof)).status, 404);
  assert.equal((await readCapacity(protectedProof)).status, 204);
  assert.equal(scopes.size, 0, 'Precheck does not debit an acceptance slot');
  capacity.searchParams.set('candidate', 'a'.repeat(64));
  assert.equal((await readCapacity(protectedProof)).status, 400);
  const invoke = (method, key = protectedProof) => {
    const url = new URL(published);
    if (method === 'POST') url.searchParams.set('minimum', '3');
    return worker.fetch(new Request(url, { method, headers: { Authorization: 'Bearer ' + key } }), env);
  };
  assert.equal((await invoke('POST', proof)).status, 404, 'The ordinary key cannot book a publication reservation');
  const admission = env.READ_ADMISSION;
  env.READ_ADMISSION = { getByName: () => ({ reserveAcceptance: async () => 'daily-limit' }) };
  const exhausted = await invoke('POST');
  assert.equal(exhausted.status, 429);
  assert.equal(exhausted.headers.get('x-verdict-publication-admission'), 'daily-limit');
  assert.equal((await invoke('POST', proof)).headers.get('x-verdict-publication-admission'), null);
  env.READ_ADMISSION = admission;
  const paired = new URL('/api/internal/publication-projection', origin);
  paired.search = new URLSearchParams({ candidate: 'a'.repeat(64), active: incumbent, successor, slug: 'hades-ii',
    peer: 'transistor', ids: [games[1].id, games[3].id].join(','), minimum: '3' });
  const pairRequest = (method = 'GET') => worker.fetch(new Request(paired, { method, headers: { Authorization: 'Bearer ' + protectedProof } }), env);
  assert.equal((await pairRequest('POST')).status, 204);
  paired.searchParams.delete('minimum');
  paired.searchParams.set('certificate', successor);
  const pairAnswer = await pairRequest();
  assert.equal(pairAnswer.status, 200);
  const pairData = (await pairAnswer.json()).data;
  assert.deepEqual([pairData.game1.id, pairData.game2.id], [games[1].id, games[3].id]);
  paired.searchParams.set('ids', [games[3].id, games[1].id].join(','));
  assert.equal((await pairRequest()).status, 503, 'A reserved pair cannot exchange UUIDs');
  paired.searchParams.set('slug', 'transistor');
  assert.equal((await pairRequest()).status, 400, 'Duplicate slugs are rejected');
  paired.searchParams.set('slug', 'hades');
  paired.searchParams.set('ids', [games[0].id, games[3].id].join(','));
  paired.searchParams.set('candidate', 'b'.repeat(64));
  paired.searchParams.delete('certificate');
  paired.searchParams.set('minimum', '3');
  assert.equal((await pairRequest('POST')).status, 204);
  paired.searchParams.delete('minimum');
  paired.searchParams.set('certificate', successor);
  assert.equal((await pairRequest()).status, 503, 'Neither game can be returned when one member is denied');
  assert.equal((await invoke('POST')).status, 204);
  published.searchParams.set('certificate', successor);
  assert.equal((await invoke('GET')).status, 503, 'Protected admission does not bypass a committed deny');
  published.searchParams.set('slug', 'hades-ii');
  assert.equal((await invoke('GET')).status, 503, 'A reserved candidate cannot switch identities');
  published.searchParams.delete('certificate');
  published.searchParams.set('candidate', 'd'.repeat(64));
  assert.equal((await invoke('POST')).status, 204);
  published.searchParams.set('certificate', incumbent);
  assert.equal((await invoke('GET')).status, 503, 'Protected admission cannot serve under the old certificate');
  published.searchParams.set('certificate', successor);
  assert.equal((await invoke('GET')).status, 200);
  sql.exec('UPDATE visibility_epoch SET epoch=epoch+1');
  assert.equal((await call('compare?g1=hades&g2=hades-ii')).status, 503);
  assert.equal((await call('activity?slug=hades')).status, 503);
});

test('projection admission retains exhausted production holds and fits 1125 clean-day lookups in 36000 rows', t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(admissionSchema);
  sqlite.exec(acceptanceAdmissionSchema);
  const sql = { exec: (statement, ...params) => ({ toArray: () => sqlite.prepare(statement).all(...params) }) };
  const now = Date.parse('2026-12-07T10:55:00Z');
  const { start } = readWindow(now);
  sqlite.prepare('INSERT INTO admission VALUES (1,?, ?, 36000, 300, 0)').run('projection', start);
  assert.equal(canBookProjectionAcceptance(sql, start, now), false);
  assert.deepEqual(reserveLane(sql, 'projection', start, now), { ok: false });
  const nextDay = start + 86_400_000;
  assert.deepEqual(reserveLane(sql, 'projection', start, nextDay - 120_000), { ok: false });
  assert.deepEqual(reserveLane(sql, 'projection', start, nextDay), { ok: false });
  for (let i = 0; i < 1077; i++) {
    // The first reservation models a lost response. The budget stays debited.
    assert.deepEqual(reserveLane(sql, 'projection', nextDay, nextDay), { ok: true, start: nextDay, hold: 32 });
  }
  assert.deepEqual(reserveLane(sql, 'projection', nextDay, nextDay), { ok: false });
  const scope = 'e'.repeat(64);
  assert.equal(canBookProjectionAcceptance(sql, nextDay, nextDay), true);
  assert.equal(canBookProjectionAcceptance(sql, nextDay, nextDay + 86_400_000 - 420_000), false);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM projection_acceptance').get().count, 0);
  assert.equal(reserveProjectionAcceptance(sql, 'd'.repeat(64), scope, nextDay, nextDay + 86_400_000 - 420_000), false);
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const candidate = key.repeat(64);
    assert.equal(reserveProjectionAcceptance(sql, candidate, scope, nextDay, nextDay), true);
    assert.equal(reserveProjectionAcceptance(sql, candidate, scope, nextDay, nextDay), true, 'Retry preserves the original reservation');
    assert.equal(reserveProjectionAcceptance(sql, candidate, 'f'.repeat(64), nextDay, nextDay), false);
    for (let i = 0; i < 8; i++) {
      if (i === 6) {
        assert.equal(reserveProjectionAcceptance(sql, candidate, scope, nextDay, nextDay, 3), false);
        assert.equal(reserveProjectionAcceptance(sql, candidate, scope, nextDay, nextDay, 2), true);
      }
      assert.equal(spendProjectionAcceptance(sql, candidate, scope, nextDay, nextDay).ok, true);
    }
    assert.equal(spendProjectionAcceptance(sql, candidate, scope, nextDay, nextDay).ok, false, 'A lost read response is still charged');
    assert.equal(reserveProjectionAcceptance(sql, candidate, scope, nextDay, nextDay), false, 'An exhausted candidate cannot preflight again');
  }
  assert.equal(reserveProjectionAcceptance(sql, '7'.repeat(64), scope, nextDay, nextDay), 'daily-limit');
  assert.equal(canBookProjectionAcceptance(sql, nextDay, nextDay), false);
  assert.deepEqual({ ...sqlite.prepare('SELECT permits,held FROM admission').get() }, { permits: 1125, held: 36000 });
  const restoredDay = nextDay + 86_400_000;
  assert.equal(canBookProjectionAcceptance(sql, restoredDay, restoredDay), true);
  assert.equal(reserveProjectionAcceptance(sql, '7'.repeat(64), scope, restoredDay, restoredDay), true);
  assert.deepEqual({ ...sqlite.prepare('SELECT permits,held FROM admission').get() }, { permits: 8, held: 256 });
});

test('the fourth signed candidate can book against the observed production admission state', t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(admissionSchema);
  sqlite.exec(acceptanceAdmissionSchema);
  const sql = { exec: (statement, ...params) => ({ toArray: () => sqlite.prepare(statement).all(...params) }) };
  const now = Date.parse('2026-12-08T15:30:00Z');
  const { start } = readWindow(now);
  const scope = 'e'.repeat(64);
  sqlite.prepare('INSERT INTO admission VALUES (1,?, ?, 16408, 301, 0)').run('projection', start);
  const book = sqlite.prepare('INSERT INTO projection_acceptance VALUES (?, ?, ?, ?)');
  for (const [key, used] of [['a', 4], ['b', 4], ['c', 5]]) book.run(key.repeat(64), start, used, scope);
  assert.equal(reserveProjectionAcceptance(sql, 'd'.repeat(64), scope, start, now), true);
  assert.deepEqual({ ...sqlite.prepare('SELECT permits,held FROM admission').get() }, { permits: 309, held: 16664 });
  assert.equal(sqlite.prepare('SELECT sum(used) AS used FROM projection_acceptance').get().used, 13);
});
