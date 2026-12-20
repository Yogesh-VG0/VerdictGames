import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { collectRegenerationEvidence } from './regenerate-provider-evidence.mjs';
import { pendingRouteSummary, applyProviderRatings, hourlyProviderShard, providerRatingEvidence, refreshHostedPortrait, refreshHostedProviders } from './hosted-provider-regeneration.mjs';
import { publishHostedModeFacets } from './hosted-mode-facets.mjs';
import { schema } from '../database/catalogue-d1.mjs';
import { hourlyPlayersCron, matchesSlot } from '../../maintenance-cron/slots.mjs';

const id = '3d1931b3-14bf-4c68-8c77-207b819bc4b2';
const now = Date.parse('2026-12-03T12:30:00Z');
const game = { id, slug: 'hades', rawg_id: 1, igdb_id: 2, score: 92, review_count: 13, verdict_summary: 'Editorial' };
const evidence = {
  rawg: [{ id, rawgId: 1, observedAt: new Date(now).toISOString(), rating: 4.5, ratingCount: 11, metacritic: null }],
  igdb: [{ id, igdbId: 2, slug: game.slug, igdb: { aggregatedRating: 91.4, aggregatedRatingCount: 5 } }],
};

test('owned hourly slots cover each provider shard once per cycle across midnight', () => {
  const first = Date.parse('2026-12-07T00:13:00Z');
  const slots = Array.from({ length: 24 * 6 }, (_, index) => first + index * 3_600_000)
    .filter(time => matchesSlot(hourlyPlayersCron, time));
  const shards = slots.map(hourlyProviderShard);
  assert.equal(new Set(shards.slice(0, 64).map(row => row.first)).size, 64);
  assert.equal(new Set(shards.slice(64, 128).map(row => row.first)).size, 64);
  assert.deepEqual(shards.slice(0, 64).map(row => row.first), shards.slice(64, 128).map(row => row.first));
});

test('requires matched provider identity and preserves user and editorial evidence', () => {
  const ratings = providerRatingEvidence([game], evidence, now);
  assert.deepEqual(ratings.map(row => row.fields), [{ rawg_rating: 4.5 }, { igdb_rating: 91 }]);
  const persisted = ratings.map(row => ({ game_id: row.id, provider: row.provider, provider_id: row.providerId,
    observed_at: row.observedAt, fields: JSON.stringify({ ...row.fields, review_count: 999, verdict_summary: 'Replaced' }) }));
  assert.deepEqual(applyProviderRatings(game, persisted, now), { ...game, rawg_rating: 4.5, igdb_rating: 91 });
  assert.deepEqual(applyProviderRatings(game, persisted, now + 8 * 86_400_000), game);
  assert.throws(() => providerRatingEvidence([{ ...game, rawg_id: 3 }], evidence, now), /mapped game/);
});

test('retains normalized modes with the exact IGDB rating observation', () => {
  const igdb = { ...evidence.igdb[0], igdb: { ...evidence.igdb[0].igdb,
    modes: ['co-op', 'co-op', 'multiplayer', 'single-player'] } };
  const sampled = { rawg: [], igdb: [igdb] };
  const [row] = providerRatingEvidence([game], sampled, now);
  assert.deepEqual(row.fields, { igdb_rating: 91, igdb_modes: { slug: 'hades', modes: ['co-op', 'multiplayer', 'single-player'] } });
  assert.throws(() => providerRatingEvidence([{ ...game, slug: 'hades-ii' }], sampled, now), /mapped game/);
  assert.deepEqual(providerRatingEvidence([game], { rawg: [], igdb: [
    { ...igdb, igdb: { ...igdb.igdb, aggregatedRatingCount: 0 } },
  ] }, now), []);
});

test('publishes exact incrementally observed modes under the same certificate and bounded hold', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const sql of schema) sqlite.exec(sql);
  sqlite.exec(`CREATE TABLE catalogue_provider_evidence(game_id TEXT,provider TEXT,provider_id INTEGER,observed_at INTEGER,fields TEXT,
    PRIMARY KEY(game_id,provider)) WITHOUT ROWID;
    CREATE TABLE browse_release(slot INTEGER PRIMARY KEY, generation TEXT, certificate TEXT, observed_at INTEGER, expires_at INTEGER, modes TEXT)`);
  const peer = { ...game, id: 'd0fc2732-655e-4916-8c9f-e07a6b13c401', slug: 'other-edition' };
  const seed = { ...game, id: 'b1488368-10a4-424c-b04b-02b045e9071e', slug: 'counter-strike-2', steam_app_id: 730, igdb_id: 3 };
  for (const [index, row] of [game, peer, seed].entries()) {
    const rank = index + 1;
    sqlite.prepare("INSERT INTO game VALUES (?,?,?,'','','',?,'{}',?,'{}')").run(row.id, row.slug, row.slug, rank, JSON.stringify(row));
    sqlite.prepare("INSERT INTO facet VALUES ('browse','',?,?),('provider-igdb',?,?,?)")
      .run(rank, row.id, String(row.igdb_id), rank, row.id);
  }
  sqlite.prepare("INSERT INTO facet VALUES ('discovery-ready','co-op-v1',0,?),('discovery-ready','multiplayer-v1',0,?),('mode','multiplayer',3,?)")
    .run(game.id, seed.id, seed.id);
  const fence = { generation: 'c'.repeat(64), epoch: 2, denied: [] };
  sqlite.prepare("INSERT INTO browse_release VALUES (1,?,?,?,?, '{}')").run('d'.repeat(64), fence.generation, now, now + 5000);
  const plans = [];
  const db = { prepare(sql, bound) { return { bind(...args) { return {
    all: async () => {
      if (/FROM json_each\(\?\) j/.test(sql)) plans.push(...sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail));
      assert.ok(Number.isSafeInteger(bound));
      return { results: sqlite.prepare(sql).all(...args) };
    },
    first: async () => sqlite.prepare(sql).get(...args),
  }; } }; }, async batch(statements) {
    sqlite.exec('BEGIN');
    try { const results = await Promise.all(statements.map(statement => statement.all())); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  const observation = (target, modes, observedAt = now) => ({ id: target.id, provider: 'igdb', providerId: target.igdb_id, observedAt,
    fields: { igdb_modes: { slug: target.slug, modes } } });
  function persist(rows) {
    for (const row of rows) sqlite.prepare('INSERT OR REPLACE INTO catalogue_provider_evidence VALUES (?,?,?,?,?)')
      .run(row.id, row.provider, row.providerId, row.observedAt, JSON.stringify(row.fields));
  }
  const rows = [observation(game, ['co-op', 'multiplayer']), observation(seed, ['single-player'])];
  persist(rows);
  const holds = [];
  const run = overrides => publishHostedModeFacets({ db, fence, rows, cohort: [game, seed], clock: () => now,
    reserve: async (_, writes) => holds.push(writes), readFence: async () => fence, ...overrides });
  assert.equal(await run(), 0, 'another catalogue edition claims the IGDB ID');
  sqlite.prepare("DELETE FROM facet WHERE kind='provider-igdb' AND game_id=?").run(peer.id);
  await assert.rejects(() => run({ reserve: async () => { throw Error('quota'); } }), /quota/);
  await assert.rejects(() => run({ readFence: async () => ({ ...fence, denied: [game.id] }) }), /Visibility changed/);
  holds.length = 0;
  assert.equal(await run({ reserve: async () => persist([observation(game, ['single-player'], now + 1)]) }), 0,
    'a newer observation between planning and admission prevents a stale write');
  persist(rows);
  assert.equal(await run(), 2);
  assert.deepEqual(holds, [3]);
  assert.equal(await run(), 0, 'an unchanged slot creates neither writes nor a new revision');
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM facet WHERE kind='mode'").get().n, 3);
  const replacement = [observation(game, ['single-player'], now + 1)];
  persist(replacement);
  assert.equal(await run(), 0, 'superseded evidence cannot remove or add membership');
  assert.equal(await run({ rows: replacement, clock: () => now + 1 }), 2);
  assert.equal(sqlite.prepare("SELECT game_id FROM facet WHERE kind='mode'").get().game_id, seed.id);
  assert.ok(plans.some(plan => /SEARCH facet USING PRIMARY KEY.*rank</.test(plan)));
});

test('stages at most one durable provider sample per six-hour slot', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE game (id TEXT PRIMARY KEY,slug TEXT,detail TEXT)');
  sqlite.prepare('INSERT INTO game VALUES (?,?,?)').run(id, game.slug, JSON.stringify(game));
  const db = { prepare(sql) { return { bind(...params) {
    const all = async () => ({ results: sqlite.prepare(sql).all(...params), meta: { rows_written: /^INSERT/.test(sql) ? 1 : 0 } });
    return { all, first: async () => (await all()).results[0] ?? null };
  } }; }, async batch(queries) {
    sqlite.exec('BEGIN');
    try { const outcomes = await Promise.all(queries.map(x => x.all())); sqlite.exec('COMMIT'); return outcomes; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  let calls = 0;
  const input = { db, clock: () => now, readFence: async () => ({ generation: 'a'.repeat(64), denied: [] }),
    quota: async () => ({ scope: 'account', plan: 'free' }),
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: now + 10_000 }),
    collect: async rows => { calls++; assert.equal(rows[0].id, id); return evidence; } };
  assert.equal((await refreshHostedProviders({ ...input, apply: false })).outcome, 'provider-generation-verified');
  assert.equal((await refreshHostedProviders({ ...input, apply: true })).outcome, 'provider-generation-persisted');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM catalogue_provider_evidence').get().n, 2);
  assert.equal((await refreshHostedProviders({ ...input, apply: true })).outcome, 'provider-generation-current');
  assert.equal(calls, 2);
});

test('retains exact RAWG metadata separately from published releases and artwork', () => {
  const headerImage = 'https://media.rawg.io/media/games/123/valid.webp';
  const rawg = { ...evidence.rawg[0], slug: game.slug, released: '2026-12-03', tba: false, headerImage };
  const [row] = providerRatingEvidence([game], { rawg: [rawg], igdb: [] }, now);
  assert.deepEqual(row.fields, { rawg_rating: 4.5, rawg_tba: false, rawg_release_date: '2026-12-03', rawg_header_image: headerImage });
  const published = { ...game, release_date: '2020-09-17', header_image: 'reviewed' };
  assert.deepEqual(applyProviderRatings(published, [{ game_id: game.id, provider: row.provider,
    provider_id: row.providerId, observed_at: row.observedAt, fields: JSON.stringify(row.fields) }], now),
  { ...published, rawg_rating: 4.5 });

  const [unsupported] = providerRatingEvidence([game], { rawg: [{ ...rawg, released: '2026-02-31',
    headerImage: 'https://unknown.example/media/games/123/valid.webp' }], igdb: [] }, now);
  assert.deepEqual(unsupported.fields, { rawg_rating: 4.5, rawg_tba: false });
  assert.deepEqual(providerRatingEvidence([game], { rawg: [{ ...rawg, slug: 'other-edition' }], igdb: [] }, now)[0].fields,
    { rawg_rating: 4.5 });
});

test('a targeted portrait requires one visible Steam identity and stores only protected portrait evidence', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`CREATE TABLE game (id TEXT PRIMARY KEY,slug TEXT UNIQUE,detail TEXT);
    CREATE TABLE catalogue_provider_evidence (game_id TEXT, provider TEXT, provider_id INTEGER, observed_at INTEGER,
      fields TEXT, PRIMARY KEY(game_id,provider))`);
  const cover = 'https://cdn.akamai.steamstatic.com/steam/apps/1145360/header.jpg';
  const image = 'https://cdn.akamai.steamstatic.com/steam/apps/1145360/library_600x900_2x.jpg';
  const insert = sqlite.prepare('INSERT INTO game VALUES (?,?,?)');
  insert.run(id, game.slug, JSON.stringify({ steam_app_id: 1145360, cover_image: cover }));
  const db = { prepare(sql) { return { bind(...args) {
    return { first: async () => sqlite.prepare(sql).get(...args),
      all: async () => ({ meta: { rows_written: Number(sqlite.prepare(sql).run(...args).changes) } }) };
  } }; } };
  let providerReads = 0;
  const input = { db, slug: game.slug, clock: () => now, readFence: async () => ({ generation: 'a'.repeat(64), denied: [] }),
    quota: async () => ({ scope: 'account', plan: 'free' }),
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: now + 10_000 }),
    portrait: async app => { assert.equal(app, 1145360); providerReads++; return image; } };
  await assert.rejects(refreshHostedPortrait({ ...input, readFence: async () => ({ denied: [id] }) }), /does not qualify/);
  assert.equal(providerReads, 0);
  assert.equal(await refreshHostedPortrait(input), now);
  const saved = sqlite.prepare('SELECT * FROM catalogue_provider_evidence').get();
  assert.equal(saved.fields, JSON.stringify({ steam_cover_image: image }));
  assert.equal(JSON.parse(sqlite.prepare('SELECT detail FROM game').get().detail).cover_image, cover);
  insert.run('1c43ab96-9e09-494d-86d8-50376b90d906', 'another-game', JSON.stringify({ steam_app_id: 1145360 }));
  await assert.rejects(refreshHostedPortrait(input), /does not qualify/);
  assert.equal(providerReads, 1);
});

test('signed health repairs use one mapped summary, skip denied and pending evidence, and stop after publication', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE game(id TEXT PRIMARY KEY, slug TEXT, detail TEXT); CREATE TABLE catalogue_provider_evidence(game_id TEXT,provider TEXT,provider_id INTEGER,observed_at INTEGER,fields TEXT,PRIMARY KEY(game_id,provider))");
  const db = { prepare: sql => ({ bind: (...args) => ({ first: () => sqlite.prepare(sql).get(...args) }) }) };
  const at = Date.parse('2026-12-15T02:00:00Z');
  const target = '7ccd3c11-2d98-482d-a313-09827119f2fc';
  const put = (app, fields = {}) => sqlite.prepare("INSERT OR REPLACE INTO game VALUES (?,?,?)")
    .run(target, 'age-of-empires-iii-definitive-edition', JSON.stringify({ steam_app_id: app, ...fields }));
  const check = (denied = []) => pendingRouteSummary(db, new Set(denied), at, 0);
  put(123);
  assert.equal(await check(), null);
  put(933110, { is_adult: true });
  assert.equal(await check(), null);
  put(933110);
  assert.equal(await check([target]), null);
  const row = await check();
  assert.equal(row.id, target);
  const calls = [];
  const result = await collectRegenerationEvidence([{ id, steam_app_id: 730 }, { ...row, needs_summary: 1, cover_image: null }], {
    env: { CATALOGUE_HOSTED_STEAM_AGGREGATES: 'true' }, clock: () => at,
    steam: async (app, options) => {
      calls.push([app, options]);
      return { query_summary: { total_reviews: 30, total_positive: 25, total_negative: 5, review_score_desc: 'Positive' } };
    }, portrait: async () => calls.push('portrait'),
  });
  assert.deepEqual(calls, [[933110, { languages: ['all'], limit: 1 }]]);
  assert.equal(result.steam[0].summary.total, 30);
  sqlite.prepare("INSERT INTO catalogue_provider_evidence VALUES (?,'steam',933110,?,?)")
    .run(target, at - 1000, JSON.stringify({ steam_review_summary: result.steam[0].summary }));
  assert.equal(await check(), null);
  sqlite.exec("DELETE FROM catalogue_provider_evidence");
  put(933110, { steam_review_summary: { observedAt: at - 1000 } });
  assert.equal(await check(), null);
  const later=at+7*86400000;
  assert.equal((await pendingRouteSummary(db,new Set(),later,0)).id,target);
});

test('scheduled metadata preparation alternates Steam and RAWG',async()=>{
  const {steamMetadataSlot}=await import('./provider-metadata-generation.mjs');
  assert.deepEqual([1,7,13,19].map(h=>steamMetadataSlot(Date.UTC(2026,11,20,h,13))),[true,false,true,false]);
});

test('hourly collection rotates reviewed summaries on owned Steam slots even after delayed execution', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE game(id TEXT PRIMARY KEY, slug TEXT, detail TEXT); CREATE TABLE catalogue_provider_slot(slot INTEGER); CREATE TABLE catalogue_provider_evidence(game_id TEXT,provider TEXT,provider_id INTEGER,observed_at INTEGER,fields TEXT)');
  const db = { prepare: sql => ({ bind: (...args) => ({
    first: () => sqlite.prepare(sql).get(...args),
    all: () => ({ results: sqlite.prepare(sql).all(...args) }),
  }) }) };
  for (const [key, slug, app] of [
    ['7ccd3c11-2d98-482d-a313-09827119f2fc', 'age-of-empires-iii-definitive-edition', 933110],
    ['05035f3c-cc92-4579-8f47-359340dcb86e', 'marvel-rivals', 2767030],
    ['a47c3af5-61d1-4416-af66-376c528f61e3', 'stardew-valley', 413150],
  ]) sqlite.prepare('INSERT INTO game VALUES (?,?,?)').run(key, slug, JSON.stringify({ steam_app_id: app }));
  const selected = [];
  for (const h of [1, 7, 13, 19, 25]) {
    const slotTime = Date.UTC(2026, 11, 20, h, 13);
    await refreshHostedProviders({ db, slotTime, ratingCoverage: true, apply: false,
      clock: () => slotTime + 3600000, readFence: () => ({ denied: [] }),
      quota: () => ({ scope: 'account', plan: 'free' }),
      env: { CATALOGUE_HOSTED_METADATA_UPDATES: 'true', CATALOGUE_HOSTED_STEAM_AGGREGATES: 'true' },
      collect: cohort => {
        selected.push(cohort.filter(row => row.needs_summary).map(row => row.steam_app_id));
        return { rawg: [], igdb: [], steam: [] };
      },
    });
  }
  assert.deepEqual(selected.map(row => row.length), [1, 0, 1, 0, 1]);
  assert.deepEqual(selected.flat().sort(), [2767030, 413150, 933110]);
});
