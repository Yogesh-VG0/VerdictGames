import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { qualifiedRawgMetadata, planMissingProviderMetadata } from './provider-metadata-fields.mjs';
import { applyMetadataReceipt, bindMetadataAssets, makeMetadataCandidate, revalidateMetadataCanaries,
  verifyMetadataReceipt } from './provider-metadata-generation.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

const id = '30000000-0000-4000-8000-000000000001';
const photo = 'https://media.rawg.io/media/screenshots/test.jpg';
const summary = 'Explore a hand-painted world of hidden paths and mechanical puzzles.';
const old = { id, slug: 'fixture-game', rawg_id: 100, title: 'Fixture Game', screenshots: [],
  release_date: '2024-11-01', release_status: 'released', score: 88, review_count: 43 };
const source = { ...old, release_date: '2024-11-08' };
const evidence = { rawg_screenshots: [photo], rawg_description: summary, rawg_release_date: source.release_date };

test('provider metadata qualifies an exact edition and protects existing editorial and user evidence', () => {
  const item = { id: 100, slug: old.slug, name: old.title, description_raw: summary, background_image: photo };
  const target = { rawg_id: 100, slug: old.slug };
  assert.deepEqual(qualifiedRawgMetadata({ ...item, slug: 'different-edition' }, target), {});
  const hero = 'https://media.rawg.io/media/games/test.jpg';
  assert.deepEqual(qualifiedRawgMetadata({ ...item, background_image: hero }, target, [
    { image: photo }, { image: photo }, { image: 'https://evil.example/image.jpg' }, { image: 'http://media.rawg.io/image.jpg' },
  ]), { rawg_header_image: hero, rawg_description: summary, rawg_screenshots: [photo] });
  assert.deepEqual(planMissingProviderMetadata(old, { ...source, igdb_summary: 'Keep this reviewed text.' }, evidence, 100),
    { screenshots: [photo], release_date: '2024-11-08' });
  assert.deepEqual(planMissingProviderMetadata(old, { ...source, is_adult: true }, evidence, 100), {});
  assert.deepEqual(planMissingProviderMetadata(old, { ...source, rawg_id: 101 }, evidence, 100), {});
  assert.deepEqual(planMissingProviderMetadata(old, { ...source, release_date: '2025-01-02' },
    { rawg_release_date: '2025-01-02' }, 100), {});
});

function sqliteFixture(detail, recordedAt) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE game(id TEXT PRIMARY KEY, slug TEXT, detail TEXT, card TEXT);
    CREATE TABLE search_source(ordinal INTEGER PRIMARY KEY, evidence TEXT);
    CREATE TABLE catalogue_provider_evidence(game_id TEXT, provider TEXT, provider_id INTEGER, observed_at INT, fields TEXT)`);
  sql.prepare('INSERT INTO game VALUES (?,?,?,?)').run(id, detail.slug, JSON.stringify(detail),
    JSON.stringify({ id, score: detail.score, release_date: detail.release_date }));
  sql.prepare('INSERT INTO search_source VALUES (?,?)').run(10, JSON.stringify({ id, release_date: detail.release_date }));
  sql.prepare('INSERT INTO catalogue_provider_evidence VALUES (?,?,?,?,?)').run(id, 'rawg', 100, recordedAt, JSON.stringify(evidence));
  const d1 = {
    prepare(text) {
      return { bind(...args) { return {
        async first() { return sql.prepare(text).get(...args); },
        async all() {
          if (text.startsWith('SELECT')) return { results: sql.prepare(text).all(...args).map(row => ({ ...row })) };
          return { meta: { rows_written: sql.prepare(text).run(...args).changes } };
        },
      }; } };
    },
    async batch(commands) { return Promise.all(commands.map(command => command.all())); },
  };
  return { sql, d1 };
}

test('a certified metadata generation atomically changes the public projection and verifies its exact receipt', async () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const fixture = sqliteFixture(old, now - 20_000);
  const sourceStub = row => ({ begin: async (_, read) => read(Object.assign(async () => [row], {
    unsafe: () => ({ simple: async () => {} }),
  })) });
  const baseline = { 'game/fixture-game.html': '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64) };
  const hashes = { ...baseline, 'game/fixture-game.html': '3'.repeat(64) };
  const active = { generation: '4'.repeat(64), sourceControlsSha256: '5'.repeat(64), projectionSha256: '6'.repeat(64),
    assetSha256: migrationDigest(baseline), sitemapSha256: baseline['sitemap-catalogue.xml'],
    routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const patch = planMissingProviderMetadata(old, source, evidence, 100);
  const refresh = { baseGeneration: active.generation, id, slug: old.slug, providerId: 100, observedAt: now - 20_000,
    evidenceSha256: migrationDigest(evidence), sourceSha256: migrationDigest(source), patch };
  const state = { denied: [], epoch: 1, pending: 0 };
  const { plan, release } = bindMetadataAssets({ active, baseline, hashes, refresh, state });
  assert.throws(() => bindMetadataAssets({ active, baseline, hashes, refresh, state: { ...state, denied: [id] } }), /certified/);
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  const hold = async budget => ({ ...budget, rows: budget.writes, deadline: now + 1_000 });
  await assert.rejects(() => verifyMetadataReceipt(fixture.d1, sourceStub({ ...source, description: 'Editorial change' }),
    candidate, () => now), /authoritative/);
  await applyMetadataReceipt(fixture.d1, sourceStub(source), candidate, hold, () => now);
  await applyMetadataReceipt(fixture.d1, sourceStub(source), candidate, () => assert.fail('already persisted'), () => now);
  const row = JSON.parse(fixture.sql.prepare('SELECT detail FROM game WHERE id=?').get(id).detail);
  assert.equal(row.score, old.score);
  assert.equal(row.review_count, old.review_count);
  assert.equal(row.description, summary);
  assert.deepEqual(row.published_metadata.screenshots.value, [photo]);
  assert.equal(row.published_metadata.release_date.value, source.release_date);
  fixture.sql.close();
});

test('a single-game update keeps a developer canary and can requalify the exact upload after Vercel deployment drift', () => {
  const stage = 'dpl_initial';
  const live = 'dpl_current';
  const developerPath = '/developers/fixture-studio';
  const developerDocument = developerPath.slice(1) + '.html';
  const doc = { '/game/fixture-game': '1'.repeat(64) };
  const before = { [developerDocument]: '2'.repeat(64) };
  const after = { ...before, 'game/fixture-game.html': doc['/game/fixture-game'] };
  const active = { routingVersion: stage, assetSha256: migrationDigest(before) };
  const release = { routingVersion: stage, assetSha256: migrationDigest(after) };
  const plan = { manifest: { artifacts: { vercel: migrationDigest(stage) },
    providerMetadata: { refresh: { slug: 'fixture-game' }, documents: doc } } };
  const current = { successor: active, canaries: { visible: [developerPath], denied: ['/game/withdrawn'] } };
  const draft = makeMetadataCandidate({ plan, release, staged: {}, current, from: 1, until: 2 });
  assert.deepEqual(draft.canaries.visible, ['/game/fixture-game', developerPath]);
  const interrupted = { ...draft, canaries: { ...draft.canaries, visible: ['/game/fixture-game'] } };
  const repaired = revalidateMetadataCanaries(interrupted, 'Fixture Studio', before, after, live);
  assert.deepEqual(repaired.canaries.visible, draft.canaries.visible);
  assert.deepEqual(repaired.canaries.changedDocuments, doc);
  assert.equal(repaired.stagedRoutingVersion, stage);
  assert.equal(repaired.active.routingVersion, live);
  assert.equal(repaired.successor.routingVersion, live);
  assert.equal(repaired.plan, draft.plan);
  assert.throws(() => revalidateMetadataCanaries(interrupted, 'Unrelated Studio', before, after, live), /certified developer/);
  assert.throws(() => revalidateMetadataCanaries(interrupted, 'Fixture Studio', before,
    { ...after, [developerDocument]: '3'.repeat(64) }, live), /original certified Worker/);
});
