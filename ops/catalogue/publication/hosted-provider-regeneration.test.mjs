import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyProviderRatings, providerRatingEvidence, refreshHostedPortrait, refreshHostedProviders } from './hosted-provider-regeneration.mjs';

const id = '3d1931b3-14bf-4c68-8c77-207b819bc4b2';
const now = Date.parse('2026-12-03T12:30:00Z');
const game = { id, slug: 'hades', rawg_id: 1, igdb_id: 2, score: 92, review_count: 13, verdict_summary: 'Editorial' };
const evidence = {
  rawg: [{ id, rawgId: 1, observedAt: new Date(now).toISOString(), rating: 4.5, ratingCount: 11, metacritic: null }],
  igdb: [{ id, igdbId: 2, slug: game.slug, igdb: { aggregatedRating: 91.4, aggregatedRatingCount: 5 } }],
};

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
  assert.deepEqual(row.fields, { igdb_rating: 91, igdb_modes: { slug: 'hades', modes: ['co-op', 'multiplayer'] } });
  assert.throws(() => providerRatingEvidence([{ ...game, slug: 'hades-ii' }], sampled, now), /mapped game/);
  assert.deepEqual(providerRatingEvidence([game], { rawg: [], igdb: [
    { ...igdb, igdb: { ...igdb.igdb, aggregatedRatingCount: 0 } },
  ] }, now), []);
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
