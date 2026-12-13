import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { qualifiedRawgMetadata, planMissingProviderMetadata } from './provider-metadata-fields.mjs';
import { applyMetadataReceipt, bindMetadataAssets, findProviderMetadata, makeMetadataCandidate, metadataRolloverWindow, revalidateMetadataCanaries,
  verifyMetadataReceipt } from './provider-metadata-generation.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { catalogueRows, schema, statements, placeholders } from '../database/catalogue-d1.mjs';
import { createSearchSource, searchSourceInsert, searchSourceSchema } from '../database/search-source-index.mjs';
import { reviewedPlatformGames, valheimDeveloper } from '../../../src/lib/utils/reviewed-game-metadata.mjs';

const id = '30000000-0000-4000-8000-000000000001';

test('an unclaimed scoped metadata successor can requalify after UTC rollover while its evidence is fresh', () => {
  const from = Date.parse('2026-12-08T20:15:00Z');
  const until = Date.parse('2026-12-08T23:15:00Z');
  const midnight = Date.parse('2026-12-09T00:00:00Z');
  const expiresAt = midnight + 7 * 86400_000;
  const refresh = { kind: 'steam-reviews', observedAt: from - 1000 };
  assert.equal(metadataRolloverWindow(refresh, from, until, expiresAt, midnight - 1), null);
  assert.deepEqual(metadataRolloverWindow(refresh, from, until, expiresAt, midnight),
    { from: midnight, until: midnight + 30 * 60_000 });
  assert.equal(metadataRolloverWindow(refresh, from, until, midnight + 19 * 60_000, midnight), null);
  assert.equal(metadataRolloverWindow({ ...refresh, kind: 'reviewed-presentation' }, from, until, expiresAt, midnight), null);
  assert.equal(metadataRolloverWindow({ ...refresh, observedAt: midnight - 86400_000 }, from, until, expiresAt, midnight), null);
  assert.equal(metadataRolloverWindow(refresh, midnight, midnight + 180_000, expiresAt, midnight + 180_000), null);
});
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
          if (text.startsWith('SELECT')) return { success: true, meta: { rows_written: 0 }, results: sql.prepare(text).all(...args).map(row => ({ ...row })) };
          return { success: true, meta: { rows_written: sql.prepare(text).run(...args).changes } };
        },
      }; } };
    },
    async batch(commands) {
      sql.exec('BEGIN');
      try {
        const results = [];
        for (const command of commands) results.push(await command.all());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sql, d1 };
}

test('a certified cross-year full release moves the year facet and retains existing Search tokens', async () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const incumbent = { ...old, release_status: 'early_access', is_provisional: true, verdict_label: 'COMING SOON',
    title: 'Fixture Game', developer: 'Fixture Studio', publisher: 'Fixture Games', tags: ['Early Access'],
    platforms: ['Android'], genres: ['Puzzle'], cover_image: photo, screenshots: [photo], description: summary };
  const authoritative = { ...incumbent, release_date: '2025-02-06', release_status: 'released',
    is_provisional: false, verdict_label: 'VERDICT READY' };
  const fields = { rawg_release_date: authoritative.release_date };
  const patch = planMissingProviderMetadata(incumbent, authoritative, fields, 100, true, now);
  assert.deepEqual(patch, { release_date: '2025-02-06', release_status: 'released', is_provisional: false, verdict_label: 'VERDICT READY' });
  assert.deepEqual(planMissingProviderMetadata(incumbent, { ...authoritative, is_provisional: true }, fields, 100, true, now), {});
  const fixture = sqliteFixture(incumbent, now - 20_000);
  const { sql } = fixture;
  sql.exec('DROP TABLE game; DROP TABLE search_source; ' + [...schema, ...searchSourceSchema].join('; '));
  const [row] = [...catalogueRows([incumbent])];
  sql.prepare(statements.game + ' ' + placeholders(row.game)).run(...row.game);
  for (const facet of row.facets) sql.prepare(statements.facets + ' ' + placeholders(facet)).run(...facet);
  const search = createSearchSource([incumbent], [{ game_id: id, store: 'google_play', is_verified: true }]);
  sql.prepare(searchSourceInsert.source).run(...search.source[0]);
  sql.prepare(searchSourceInsert.texts).run(...search.texts[0]);
  sql.prepare('UPDATE catalogue_provider_evidence SET fields=?').run(JSON.stringify(fields));
  const active = { generation: '4'.repeat(64), sourceControlsSha256: '5'.repeat(64), projectionSha256: '6'.repeat(64),
    sitemapSha256: '2'.repeat(64), routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const baseline = { 'game/fixture-game.html': '1'.repeat(64), 'developers/fixture-studio.html': '6'.repeat(64),
    'sitemap-catalogue.xml': active.sitemapSha256 };
  active.assetSha256 = migrationDigest(baseline);
  const refresh = { kind: 'rawg-metadata', baseGeneration: active.generation, id, slug: old.slug, providerId: 100,
    observedAt: now - 20_000, sourceSha256: migrationDigest(authoritative), evidenceSha256: migrationDigest(fields), patch,
    releaseCorrections: true, previousYear: '2024', studio: 'fixture-studio' };
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline,
    hashes: { ...baseline, 'game/fixture-game.html': '3'.repeat(64) }, state: { epoch: 1, pending: 0, denied: [] } });
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  const sourceStub = { begin: async (_, read) => read(Object.assign(async () => [authoritative], {
    unsafe: () => ({ simple: async () => {} }),
  })) };
  await applyMetadataReceipt(fixture.d1, sourceStub, candidate, async budget => {
    assert.equal(budget.writes, 256);
    return { ...budget, rows: budget.writes, deadline: now + 1_000 };
  }, () => now);
  assert.equal((await verifyMetadataReceipt(fixture.d1, sourceStub, candidate, () => now)).applied, true);
  const match = q => Boolean(sql.prepare('SELECT rowid FROM search_text WHERE search_text MATCH ?').get(q));
  assert.equal(match('facets : "|y:2024|"'), false);
  assert.equal(match('facets : "|y:2025|" AND facets : "|mobile:Android|" AND title : "fixture"'), true);
  const rowAfter = JSON.parse(sql.prepare('SELECT detail FROM game WHERE id=?').get(id).detail);
  assert.equal(rowAfter.review_count, incumbent.review_count);
  assert.equal(rowAfter.score, incumbent.score);
  assert.equal(JSON.parse(sql.prepare('SELECT evidence FROM search_source').get().evidence).is_provisional, false);
  sql.close();
});

test('publishes a reviewed visual correction without mutating authoritative catalogue data', async t => {
  const now = Date.parse('2026-12-05T05:00:00Z');
  const detail = { ...old, id: valheimDeveloper.id, slug: 'valheim', developer: valheimDeveloper.oldName,
    steam_app_id: 892970, description: 'Valheim is an upcoming survival and sandbox video game', user_score: 89 };
  const fixture = sqliteFixture(detail, now);
  t.after(() => fixture.sql.close());
  fixture.sql.prepare('UPDATE game SET id=?').run(detail.id);
  let authoritative = { ...detail };
  const sql = { begin: async (_, read) => read(Object.assign(async () => [authoritative], { unsafe: () => ({ simple: async () => {} }) })) };
  const baseline = { 'game/valheim.html': '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64), 'developers/dvoid.html': '3'.repeat(64) };
  const active = { generation: '4'.repeat(64), assetSha256: migrationDigest(baseline),
    projectionSha256: '5'.repeat(64), sitemapSha256: baseline['sitemap-catalogue.xml'], routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const state = { epoch: 1, pending: 0, denied: [] };
  const args = { db: fixture.d1, sql, active, state, now, presentationSlug: detail.slug };
  const { refresh, record } = await findProviderMetadata(args);
  assert.equal(refresh.kind, 'reviewed-presentation');
  assert.equal(refresh.studio, 'dvoid');
  assert.equal(refresh.patch.developer, valheimDeveloper.name);
  assert.equal(record.developer, valheimDeveloper.oldName);
  assert.equal(record.user_score, 89);
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline, state,
    hashes: { ...baseline, 'game/valheim.html': '6'.repeat(64), 'developers/dvoid.html': '7'.repeat(64) } });
  const candidate = { active, successor: release, plan, denied: [], canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await applyMetadataReceipt(fixture.d1, sql, candidate, () => assert.fail('A presentation release must not write catalogue rows'), () => now);
  assert.deepEqual(JSON.parse(fixture.sql.prepare('SELECT detail FROM game').get().detail), detail);
  assert.equal(await findProviderMetadata({ ...args, state: { ...state, denied: [detail.id] } }), null);
  authoritative = { ...detail, description: 'New editorial copy' };
  assert.equal(await findProviderMetadata(args), null);
  await assert.rejects(verifyMetadataReceipt(fixture.d1, sql, candidate, () => now), /authoritative record changed/);
});

test('a runtime-only refresh needs matching public Steam identity and leaves catalogue records alone', async t => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  const detail = { ...old, steam_app_id: 2694490, user_score: 91 };
  const fixture = sqliteFixture(detail, now);
  t.after(() => fixture.sql.close());
  let authoritative = { ...detail };
  const sql = { begin: async (_, read) => read(Object.assign(async () => [authoritative], { unsafe: () => ({ simple: async () => {} }) })) };
  const baseline = { [`game/${detail.slug}.html`]: '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64) };
  const active = { generation: '4'.repeat(64), assetSha256: migrationDigest(baseline), projectionSha256: '5'.repeat(64),
    sitemapSha256: baseline['sitemap-catalogue.xml'], routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const state = { epoch: 1, pending: 0, denied: [] };
  const args = { db: fixture.d1, sql, active, state, now, presentationSlug: detail.slug };
  const { refresh } = await findProviderMetadata(args);
  assert.deepEqual(refresh.patch, {});
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline, state,
    hashes: { ...baseline, [`game/${detail.slug}.html`]: '3'.repeat(64) } });
  const candidate = { active, successor: release, plan, denied: [], canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await applyMetadataReceipt(fixture.d1, sql, candidate, () => assert.fail('A runtime-only release must not write catalogue records'), () => now);
  assert.deepEqual(JSON.parse(fixture.sql.prepare('SELECT detail FROM game').get().detail), detail);
  assert.equal(await findProviderMetadata({ ...args, state: { ...state, denied: [detail.id] } }), null);
  authoritative = { ...detail, steam_app_id: 730 };
  assert.equal(await findProviderMetadata(args), null);
  await assert.rejects(verifyMetadataReceipt(fixture.d1, sql, candidate, () => now), /authoritative record changed/);
});

test('a console-only presentation copies current score and release evidence without updating the catalogue', async t => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  const detail = { ...old, igdb_id: 12, steam_app_id: null, score: 55, verdict_score: 55 };
  const fixture = sqliteFixture(detail, now);
  t.after(() => fixture.sql.close());
  let authoritative = { ...detail, score: 77, verdict_score: 77, confidence: 0.25, community_score: 62,
    critic_score: 98, release_date: '2026-11-19', release_status: 'released' };
  const sql = { begin: async (_, read) => read(Object.assign(async () => [authoritative], { unsafe: () => ({ simple: async () => {} }) })) };
  const active = { generation: '4'.repeat(64) };
  const args = { db: fixture.d1, sql, active, state: { denied: [] }, now, presentationSlug: detail.slug };
  const { refresh, record } = await findProviderMetadata(args);
  assert.equal(refresh.providerId, 12);
  assert.deepEqual(refresh.patch, {});
  assert.equal(record.verdict_score, 77);
  assert.equal(record.community_score, 62);
  assert.equal(record.release_date, '2026-11-19');
  assert.equal(JSON.parse(fixture.sql.prepare('SELECT detail FROM game').get().detail).verdict_score, 55);
  authoritative = { ...authoritative, igdb_id: 13 };
  assert.equal(await findProviderMetadata(args), null);
});

test('a signed platform correction updates only the exact game and removes retired Search and Browse facets', async t => {
  const now = Date.parse('2026-12-06T00:00:00Z');
  const reviewed = reviewedPlatformGames[0];
  const detail = { ...old, id: reviewed.id, slug: reviewed.slug, title: 'Apex Legends', developer: 'Respawn', publisher: 'EA',
    steam_app_id: reviewed.app, platforms: ['PC', 'macOS', 'Nintendo Switch'], tags: ['Multiplayer'],
    genres: ['Shooter'], cover_image: photo, monetization: 'Free', user_score: 89 };
  const { sql: database, d1 } = sqliteFixture(detail, now);
  t.after(() => database.close());
  database.exec('DROP TABLE game; DROP TABLE search_source; ' + [...schema, ...searchSourceSchema].join('; '));
  const [row] = [...catalogueRows([detail])];
  database.prepare(statements.game + ' ' + placeholders(row.game)).run(...row.game);
  for (const facet of row.facets) database.prepare(statements.facets + ' ' + placeholders(facet)).run(...facet);
  const search = createSearchSource([detail]);
  database.prepare(searchSourceInsert.source).run(...search.source[0]);
  database.prepare(searchSourceInsert.texts).run(...search.texts[0]);
  // A different game legitimately matches the retired token. Verification must
  // accept its presence elsewhere in the same D1 full-text index.
  const otherOrdinal = search.texts[0][0] + 1;
  database.prepare(searchSourceInsert.texts).run(otherOrdinal, 'another game', '', '', '|p:macOS|', '');
  const sql = { begin: async (_, read) => read(Object.assign(async () => [detail], { unsafe: () => ({ simple: async () => {} }) })) };
  const baseline = { 'game/apex-legends.html': '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64) };
  const active = { generation: '4'.repeat(64), assetSha256: migrationDigest(baseline), projectionSha256: '5'.repeat(64),
    sitemapSha256: baseline['sitemap-catalogue.xml'], routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const state = { epoch: 1, pending: 0, denied: [] };
  const { refresh } = await findProviderMetadata({ db: d1, sql, active, state, now, presentationSlug: reviewed.slug });
  assert.deepEqual(refresh.patch, { platforms: reviewed.platforms });
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline, state, hashes: { ...baseline, 'game/apex-legends.html': '3'.repeat(64) } });
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await applyMetadataReceipt(d1, sql, candidate, async budget => ({ ...budget, rows: budget.writes, deadline: now + 1_000 }), () => now);
  await applyMetadataReceipt(d1, sql, candidate, () => assert.fail('An accepted retry must not write'), () => now);
  assert.deepEqual(JSON.parse(database.prepare('SELECT detail FROM game').get().detail), { ...detail, platforms: reviewed.platforms });
  const matches = token => Boolean(database.prepare('SELECT rowid FROM search_text WHERE search_text MATCH ?').get(token));
  assert.ok(matches('title : "apex" AND facets : "|p:Nintendo%20Switch%202|" AND facets : "|m:Free|"'));
  assert.equal(matches('title : "apex" AND facets : "|p:macOS|"'), false);
  assert.ok(matches('title : "another game" AND facets : "|p:macOS|"'));
});

for (const [identity, startedFree] of [[
  { id: '6b6dba9a-5837-4d3f-befa-16863c9596e7', slug: 'poly-bridge', title: 'Poly Bridge', steam_app_id: 367450, rawg_id: 14447 }, false,
], [
  { id: '6c5af75f-ed1f-443e-9984-0627cad5849d', slug: 'grounded', title: 'Grounded', steam_app_id: 962130 }, true,
]]) test(`the reviewed ${identity.slug} price remains verifiable after its D1 update`, async t => {
  const now = Date.parse('2026-12-06T00:00:00Z');
  const detail = { ...old, ...identity, developer: 'Fixture Games', publisher: 'Fixture Games',
    platforms: ['PC', 'Android'], genres: ['Simulation'], tags: [], cover_image: photo,
    is_free: startedFree, monetization: 'Free', user_score: 89 };
  const { sql: database, d1 } = sqliteFixture(detail, now);
  t.after(() => database.close());
  database.exec('DROP TABLE game; DROP TABLE search_source; ' + [...schema, ...searchSourceSchema].join('; '));
  const [row] = [...catalogueRows([detail])];
  database.prepare(statements.game + ' ' + placeholders(row.game)).run(...row.game);
  for (const facet of row.facets) database.prepare(statements.facets + ' ' + placeholders(facet)).run(...facet);
  const search = createSearchSource([detail], [{ game_id: detail.id, store: 'google_play', is_verified: true }]);
  database.prepare(searchSourceInsert.source).run(...search.source[0]);
  database.prepare(searchSourceInsert.texts).run(...search.texts[0]);
  let authoritative = detail;
  const sql = { begin: async (_, read) => read(Object.assign(async () => [authoritative], { unsafe: () => ({ simple: async () => {} }) })) };
  const document = `game/${detail.slug}.html`;
  const baseline = { [document]: '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64) };
  const active = { generation: '4'.repeat(64), assetSha256: migrationDigest(baseline), projectionSha256: '5'.repeat(64),
    sitemapSha256: baseline['sitemap-catalogue.xml'], routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const state = { epoch: 1, pending: 0, denied: [] };
  const { refresh } = await findProviderMetadata({ db: d1, sql, active, state, now, presentationSlug: detail.slug });
  assert.deepEqual(refresh.patch, { is_free: false, monetization: 'Paid' });
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline, state, hashes: { ...baseline, [document]: '3'.repeat(64) } });
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await assert.rejects(applyMetadataReceipt(d1, sql, candidate, async () => null, () => now), /write permit/);
  await applyMetadataReceipt(d1, sql, candidate, async budget => ({ ...budget, rows: budget.writes, deadline: now + 1_000 }), () => now);
  await applyMetadataReceipt(d1, sql, candidate, () => assert.fail('An accepted retry must not write'), () => now);
  const match = query => Boolean(database.prepare('SELECT rowid FROM search_text WHERE search_text MATCH ?').get(query));
  assert.equal(match('facets : "|m:Free|" AND facets : "|mobile:Android|"'), true);
  assert.equal(match('facets : "|m:Paid|"'), false);
  const stored = JSON.parse(database.prepare('SELECT detail FROM game').get().detail);
  assert.deepEqual(stored, { ...detail, is_free: false, monetization: 'Paid' });
  authoritative = { ...detail, description: 'New authoritative description' };
  await assert.rejects(verifyMetadataReceipt(d1, sql, candidate, () => now), /authoritative record changed/);
});

test('signed Steam artwork and aggregates preserve the canonical score and update the public card', async () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const detail = { ...old, steam_app_id: 570, user_score: 93, review_count: 43, cover_image: photo };
  const cover = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/570/library_capsule_2x.jpg';
  const fields = { steam_review_summary: { scope: 'all-languages', purchase: 'steam', total: 150, positive: 120, negative: 30, label: 'Very Positive' },
    steam_cover_image: cover };
  const fixture = sqliteFixture(detail, now - 20_000);
  fixture.sql.prepare("UPDATE catalogue_provider_evidence SET fields=?,provider='steam',provider_id=570").run(JSON.stringify(fields));
  const source = { begin: async (_, read) => read(Object.assign(async () => [detail], { unsafe: () => ({ simple: async () => {} }) })) };
  const baseline = { 'game/fixture-game.html': '1'.repeat(64), 'sitemap-catalogue.xml': '2'.repeat(64) };
  const active = { generation: '4'.repeat(64), sourceControlsSha256: '5'.repeat(64), projectionSha256: '6'.repeat(64),
    assetSha256: migrationDigest(baseline), sitemapSha256: baseline['sitemap-catalogue.xml'],
    routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const state = { epoch: 1, pending: 0, denied: [] };
  const change = await findProviderMetadata({ db: fixture.d1, sql: source, active, state, now, steamEnabled: true });
  assert.equal(change.refresh.kind, 'steam-reviews');
  assert.deepEqual(Object.keys(change.refresh.patch), ['steam_review_summary', 'cover_image']);
  const { plan, release } = bindMetadataAssets({ active, refresh: change.refresh, baseline,
    hashes: { ...baseline, 'game/fixture-game.html': '3'.repeat(64) }, state });
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await applyMetadataReceipt(fixture.d1, source, candidate,
    async budget => {
      assert.equal(budget.writes, 4);
      return { ...budget, rows: budget.writes, deadline: now + 1_000 };
    }, () => now);
  const row = fixture.sql.prepare('SELECT detail,card FROM game WHERE id=?').get(id);
  const published = JSON.parse(row.detail);
  assert.equal(published.steam_review_summary.total, 150);
  assert.equal(published.user_score, 93);
  assert.equal(published.review_count, 43);
  assert.equal(published.score, 88);
  assert.equal(published.cover_image, cover);
  assert.equal(JSON.parse(row.card).cover_image, cover);
  assert.equal(JSON.parse(fixture.sql.prepare('SELECT evidence FROM search_source').get().evidence).cover_image, cover);
  await applyMetadataReceipt(fixture.d1, source, candidate, () => assert.fail('An exact reconciliation must not reserve new metadata writes'),
    () => candidate.until + 1);
  assert.deepEqual(fixture.sql.prepare('SELECT detail,card FROM game WHERE id=?').get(id), row);
  await assert.rejects(verifyMetadataReceipt(fixture.d1, source, candidate, () => now + 86_400_000), /outside its signed scope/);
  fixture.sql.close();
});

test('a paired Steam projection rejects either stale prerequisite and recovers one committed batch', async t => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const observed = now - 1000;
  const otherId = '30000000-0000-4000-8000-000000000002';
  const first = { ...old, steam_app_id: 570, cover_image: photo };
  const second = { ...first, id: otherId, slug: 'fixture-peer', steam_app_id: 440 };
  const fixture = sqliteFixture(first, observed);
  const sql = fixture.sql;
  t.after(() => sql.close());
  const evidenceFor = app => ({
    steam_review_summary: { scope: 'all-languages', purchase: 'steam', total: 150, positive: 120, negative: 30, label: 'Very Positive' },
    steam_cover_image: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${app}/library_capsule_2x.jpg`,
  });
  sql.prepare("UPDATE catalogue_provider_evidence SET fields=?,provider='steam',provider_id=570").run(JSON.stringify(evidenceFor(570)));
  sql.prepare('INSERT INTO game VALUES (?,?,?,?)').run(otherId, second.slug, JSON.stringify(second), JSON.stringify({ id: otherId }));
  sql.prepare('INSERT INTO search_source VALUES (?,?)').run(11, JSON.stringify({ id: otherId }));
  sql.prepare('INSERT INTO catalogue_provider_evidence VALUES (?,?,?,?,?)').run(otherId, 'steam', 440, observed, JSON.stringify(evidenceFor(440)));
  const source = { begin: async (_, read) => read(Object.assign(async (_strings, ...values) => [values.at(-1) === id ? first : second],
    { unsafe: () => ({ simple: async () => {} }) })) };
  const baseline = { 'game/fixture-game.html': '1'.repeat(64), 'game/fixture-peer.html': '2'.repeat(64),
    'developers/fixture-studio.html': '7'.repeat(64), 'sitemap-catalogue.xml': '8'.repeat(64) };
  const active = { generation: '4'.repeat(64), projectionSha256: '6'.repeat(64), epoch: 0,
    assetSha256: migrationDigest(baseline), sitemapSha256: baseline['sitemap-catalogue.xml'],
    routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000 };
  const state = { epoch: 0, pending: 0, denied: [] };
  const change = await findProviderMetadata({ db: fixture.d1, sql: source, active, state, now, steamEnabled: true, steamPairs: true });
  assert.equal(change.refresh.kind, 'steam-metadata-pair');
  const { plan, release } = bindMetadataAssets({ active, baseline, state, refresh: change.refresh,
    hashes: { ...baseline, 'game/fixture-game.html': '9'.repeat(64), 'game/fixture-peer.html': 'a'.repeat(64) } });
  const candidate = makeMetadataCandidate({ plan, release, staged: {}, current: { successor: active, denied: [],
    canaries: { visible: ['/developers/fixture-studio'], denied: ['/game/withdrawn'] } }, from: now, until: now + 60_000 });
  const permit = budget => ({ ...budget, rows: budget.writes, deadline: now + 1000 });
  const clock = () => now;
  const detail = gameId => sql.prepare('SELECT detail FROM game WHERE id=?').get(gameId).detail;
  await assert.rejects(applyMetadataReceipt(fixture.d1, source, candidate, budget => {
    sql.prepare('UPDATE catalogue_provider_evidence SET observed_at=observed_at+1 WHERE game_id=?').run(otherId);
    return permit(budget);
  }, clock), /malformed JSON/);
  assert.equal(detail(id), JSON.stringify(first));
  assert.equal(detail(otherId), JSON.stringify(second));
  sql.prepare('UPDATE catalogue_provider_evidence SET observed_at=? WHERE game_id=?').run(observed, otherId);
  const batch = fixture.d1.batch;
  fixture.d1.batch = async statements => { await batch(statements); throw new Error('response lost'); };
  await assert.rejects(applyMetadataReceipt(fixture.d1, source, candidate, permit, clock), /response lost/);
  await applyMetadataReceipt(fixture.d1, source, candidate, () => assert.fail('completed pair must not spend twice'), clock);
  for (const row of [first, second]) {
    const published = JSON.parse(detail(row.id));
    assert.equal(published.steam_review_summary.appId, row.steam_app_id);
    assert.equal(published.cover_image, evidenceFor(row.steam_app_id).steam_cover_image);
  }
  await assert.rejects(verifyMetadataReceipt(fixture.d1, source, { ...candidate, denied: [otherId] }, clock), /signed scope/);
});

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


for (const sourceUpdated of [false, true]) test(`a signed Steam graduation repairs the original year with refreshed source ${sourceUpdated}`, async () => {

  const now = Date.parse('2026-12-14T00:00:00Z');
  const id = '298478cc-4a3e-4892-9ff6-aeeae15dbfd7';
  const incumbent = { ...old, id, slug:'path-of-exile-2', title:'Path of Exile 2', steam_app_id:2694490, rawg_id:391403,
    release_date:'2024-12-06', release_status:null, tags:['Early Access'], platforms:['PC'], genres:['RPG'],
    developer:'Fixture Studio', publisher:'Fixture Games', monetization:'Free', is_free:true, cover_image:photo, screenshots:[photo], description:summary };
  const authoritative = sourceUpdated ? { ...incumbent, release_status:'released', release_date:'2026-12-11' } : { ...incumbent };
  const fixture = sqliteFixture(incumbent, now - 20_000);
  const { sql } = fixture;
  sql.exec('DROP TABLE game; DROP TABLE search_source; ' + [...schema, ...searchSourceSchema].join('; '));
  const [row] = [...catalogueRows([incumbent])];
  sql.prepare(statements.game + ' ' + placeholders(row.game)).run(...row.game);
  for (const facet of row.facets) sql.prepare(statements.facets + ' ' + placeholders(facet)).run(...facet);
  const search = createSearchSource([incumbent], []);
  sql.prepare(searchSourceInsert.source).run(...search.source[0]);
  sql.prepare(searchSourceInsert.texts).run(...search.texts[0]);
  const active = { generation: '4'.repeat(64), sourceControlsSha256: '5'.repeat(64), projectionSha256: '6'.repeat(64),
    sitemapSha256: '2'.repeat(64), routingVersion: 'dpl_fixture', expiresAt: now + 86_400_000, epoch: 1 };
  const baseline = { 'game/path-of-exile-2.html': '1'.repeat(64), 'developers/fixture-studio.html': '6'.repeat(64),
    'sitemap-catalogue.xml': active.sitemapSha256 };
  active.assetSha256 = migrationDigest(baseline);
  const sourceStub = { begin: async (_, read) => read(Object.assign(async () => [authoritative], {
    unsafe: () => ({ simple: async () => {} }),
  })) };

  const { refresh } = await findProviderMetadata({ db:fixture.d1, sql:sourceStub, active, now, state:{denied:[]}, presentationSlug:incumbent.slug });
  assert.equal(refresh.previousYear, '2024');
  assert.equal(refresh.patch.release_date, '2026-12-11');
  const { plan, release } = bindMetadataAssets({ active, refresh, baseline,
    hashes: { ...baseline, 'game/path-of-exile-2.html': '3'.repeat(64) }, state: { epoch: 1, pending: 0, denied: [] } });
  const candidate = { active, successor: release, plan, denied: [], until: now + 60_000,
    canaries: { changedDocuments: plan.manifest.providerMetadata.documents } };
  await applyMetadataReceipt(fixture.d1, sourceStub, candidate, async budget => {
    assert.equal(budget.writes, 256);
    return { ...budget, rows: budget.writes, deadline: now + 1_000 };
  }, () => now);
  assert.equal((await verifyMetadataReceipt(fixture.d1, sourceStub, candidate, () => now)).applied, true);
  const match = q => Boolean(sql.prepare('SELECT rowid FROM search_text WHERE search_text MATCH ?').get(q));
  assert.equal(match('facets : "|y:2024|"'), false);
  assert.equal(match('facets : "|y:2026|" AND title : "exile"'), true);
  const rowAfter = JSON.parse(sql.prepare('SELECT detail FROM game WHERE id=?').get(id).detail);
  assert.equal(rowAfter.review_count, incumbent.review_count);
  assert.equal(rowAfter.score, incumbent.score);
  assert.equal(JSON.parse(sql.prepare('SELECT evidence FROM search_source').get().evidence).release_status, 'released');
  sql.close();
});
