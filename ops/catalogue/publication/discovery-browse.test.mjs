import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { catalogueRows, schema } from '../database/catalogue-d1.mjs';
import { formatReviewedSteamModes, reviewedSteamDiscoveryModes } from '../../../src/lib/utils/reviewed-discovery-modes.mjs';
import { discoveryBrowseQuery, parseDiscoveryBrowse } from '../edge/discovery-browse.mjs';
import { chartBlockSchema, packChartBlocks } from '../database/packed-chart-blocks.mjs';
import worker from '../edge/precomputed-browse-worker.mjs';

test('lead on sparse postings without dropping family members or review thresholds', () => {
  const params = new URLSearchParams({sort:'catalogue-rank',platform:'PlayStation 5',year:'2024',genre:'Action',minReviews:'100'});
  const filters = () => parseDiscoveryBrowse(params).filters;
  assert.deepEqual(filters(), [['year','2024'],['genre','action'],['min-reviews','100'],['platform','playstation 5','playstation 4']]);
  params.set('mode','co-op');
  assert.deepEqual(filters()[0], ['mode','co-op']);
  params.delete('mode');
  params.delete('year');
  params.set('platform','Nintendo Switch 2');
  assert.deepEqual(filters()[0], ['platform','nintendo switch 2']);
});

test('reviewed storefront modes require an exact edition', () => {
  const game = { id: 'b1488368-10a4-424c-b04b-02b045e9071e', slug: 'counter-strike-2', steam_app_id: 730 };
  assert.deepEqual(reviewedSteamDiscoveryModes(game), ['multiplayer']);
  assert.equal(formatReviewedSteamModes({ id: game.id, slug: game.slug, steamAppId: game.steam_app_id }), 'Multiplayer');
  assert.equal(formatReviewedSteamModes({ id: game.id, slug: game.slug, steamAppId: 570 }), '');
  assert.deepEqual(reviewedSteamDiscoveryModes({ ...game, slug: 'counter-strike-global-offensive' }), []);
  assert.deepEqual(reviewedSteamDiscoveryModes({ ...game, steam_app_id: 570 }), []);
  assert.deepEqual(reviewedSteamDiscoveryModes({ ...game, id: 'different-row' }), []);
});

test('public Browse Worker honors combined facet scope, sparse cursor pages and visibility fences', async t => {
  const now = Date.parse('2026-12-11T12:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const sql of schema) db.exec(sql);
  for (const file of ['withdrawal-ledger.sql', 'source-mutation-barrier.sql', 'source-mutation-visibility.sql']) {
    db.exec(readFileSync(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  const games = Array.from({ length: 152 }, (_, index) => ({
    id: `a0000000-0000-4000-8000-${String(index).padStart(12, '0')}`, slug: 'game-' + index, title: 'Game ' + index,
    developer: 'Studio', publisher: 'Publisher', cover_image: '/cover.webp', release_date: '2022-10-01',
    score: 90, verdict_score: 99 - index / 20, confidence: 80, igdb_id: 3000 + index, tags: ['Strategy', 'Co-op'],
    genres: ['Action'], platforms: index === 70 ? ['PC'] : ['Nintendo Switch 2'], monetization: 'Paid',
    review_count: index >= 68 && index !== 69 ? 1000 : 999, release_status: 'released', explore_primary_safe: true,
  }));
  const evidence = new Map(games.filter((_, index) => index !== 71).map(game => [game.id, {
    source: 'igdb', slug: game.slug, providerId: game.igdb_id, modes: ['co-op'],
  }]));
  const insertGame = db.prepare('INSERT INTO game VALUES (?,?,?,?,?,?,?,?,?,?)');
  const insertFacet = db.prepare('INSERT INTO facet VALUES (?,?,?,?)');
  for (const { game, facets } of catalogueRows(games, [], evidence, { day: '2026-12-11' })) {
    insertGame.run(...game);
    for (const row of facets) insertFacet.run(...row);
  }
  db.exec(`CREATE TABLE browse_release (slot INTEGER PRIMARY KEY, generation TEXT, certificate TEXT, observed_at INTEGER, expires_at INTEGER, modes TEXT NOT NULL);
    INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES ('fixture',printf('%064d',0));
    UPDATE source_mutation_barrier SET outcome='committed',source_xid='1',receipt_sha256='fixture',deleted_games_json='[]'`);
  db.prepare("INSERT INTO source_deleted_game VALUES (?,?,'fixture')").run(games[72].id, games[72].slug);
  db.prepare("INSERT INTO source_hidden_game VALUES (?,'fixture')").run(games[73].id);
  db.prepare("INSERT INTO visibility_command VALUES ('withdrawn',?,'admin',?,'withdraw',1,2)").run(games[74].id, games[74].slug);
  const generation = 'd'.repeat(64);
  const certificate = 'c'.repeat(64);
  db.prepare('INSERT INTO visibility_certificate SELECT ?,?,epoch FROM visibility_epoch').run(certificate, certificate);
  db.prepare('UPDATE visibility_epoch SET active_generation=?').run(certificate);
  db.prepare('INSERT INTO browse_release VALUES (1,?,?,?,?,?)').run(generation, certificate, now, now + 5000, '{}');

  const origin = 'https://browse.example.test';
  const rate = { limit: async () => ({ success: true }) };
  let statements = 0;
  const store = { prepare(query) { return { bind(...args) { return { async all() {
    statements++;
    return { success: true, results: db.prepare(query).all(...args), meta: { rows_read: 1 } };
  } }; } }; } };
  const env = { BROWSE_ROLLING: '1', CATALOGUE_INDEXED_LOOKUPS: '1', CATALOGUE_DISCOVERY_BROWSE: '1',
    CATALOGUE_SERVICE_ORIGIN: origin, PROBE_KEY: 'a'.repeat(64),
    CATALOGUE: store, VISIBILITY: store, CATALOGUE_BURST: rate, CATALOGUE_CLIENT_BURST: rate,
    READ_ADMISSION: { getByName: () => ({ reserve: async (_, start) => ({ ok: true, start, hold: 1000 }) }) },
  };
  const call = query => worker.fetch(new Request(origin + '/api/internal/catalogue?' + query,
    { headers: { Authorization: 'Bearer ' + env.PROBE_KEY } }), env);
  const scope = 'sort=catalogue-rank&minReviews=1000&mode=co-op&platform=Nintendo+Switch&monetization=Paid&genre=Strategy&year=2022';
  for (const invalid of [scope + '&q=Game', scope + '&minReviews=100', scope + '&page=2', scope.replace('1000', '42'),
    scope.replace('Nintendo+Switch', 'Android'), scope.replace('catalogue-rank', 'top-rated'), 'after=5', 'sort=highest-rated&minScore=101', 'sort=highest-rated&year=2011&toYear=2012',
    'sort=most-reviewed&fromYear=2020&toYear=2019', 'sort=hidden-gems&developer=+', scope+'&publisher=Valve']) {
    assert.equal((await call(invalid)).status, 400);
  }
  assert.equal(statements, 0);

  // The only matching PC game falls outside the first sparse candidate window.
  const pc = 'sort=catalogue-rank&platform=PC&minReviews=100&mode=co-op';
  const matches = [];
  let pcQuery = pc;
  for (let page = 1; page <= 4; page++) {
    const response = await call(pcQuery);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    matches.push(...data.items.map(item => item.slug));
    if (!data.nextCursor) break;
    pcQuery = pc + '&page=' + (page + 1) + '&after=' + data.nextCursor;
  }
  assert.deepEqual(matches, ['game-70']);

  const longName = encodeURIComponent('\u6e38'.repeat(120));
  assert.equal((await call('sort=highest-rated&developer='+longName+'&publisher='+longName)).status,200);
  assert.equal((await call('sort=highest-rated&developer='+longName+'X')).status,400);
  const volume = (await (await call('sort=most-reviewed')).json()).data;
  assert.equal(volume.items[0].slug, 'game-68');
  for (const index of [72,73,74]) assert.ok(!volume.items.some(row=>row.slug==='game-'+index));
  assert.equal((await call('sort=highest-rated&page=2&after='+volume.nextCursor)).status,503);
  assert.equal((await call('sort=most-reviewed&page=2&after='+volume.nextCursor)).status,200);
  assert.equal((await call('sort=most-reviewed&minScore=75&page=2&after='+volume.nextCursor)).status,503);
  const historical = (await (await call('sort=highest-rated&year=2022')).json()).data;
  assert.equal(historical.items[0].slug,'game-0');
  const gems = (await (await call('sort=hidden-gems')).json()).data;
  assert.equal(gems.items[0].slug,'game-0');
  db.exec("DELETE FROM facet WHERE kind='discovery-ready' AND key='hidden-gems-v2'");
  assert.equal((await call('sort=hidden-gems')).status,503);

  const pin = 'e'.repeat(64);
  const name = 'isolated_chart_' + pin;
  db.exec(chartBlockSchema.replace('chart_block',name));
  const packed = packChartBlocks(db.prepare("SELECT kind,key,rank,game_id FROM facet WHERE kind='chart'").all()
    .map(row => [row.kind,row.key,row.rank,row.game_id]));
  for (const values of packed) db.prepare('INSERT INTO ' + name + ' VALUES(?,?,?)').run(...values);
  db.exec('SAVEPOINT physical');
  db.exec("DELETE FROM facet WHERE kind='chart' AND key='most-reviewed'");
  db.prepare("UPDATE browse_release SET modes=json_set(modes,'$._chartBlocks',?)").run(pin);
  assert.equal((await call('sort=most-reviewed')).status,503);
  env.CATALOGUE_CHART_BINDING = [certificate,generation,pin].join(':');
  const packedPage = (await (await call('sort=most-reviewed')).json()).data;
  assert.deepEqual(packedPage.items,volume.items);
  assert.equal((await call('sort=most-reviewed&page=2&after='+volume.nextCursor)).status,503);
  assert.equal((await call('sort=most-reviewed&page=2&after='+packedPage.nextCursor)).status,200);
  env.CATALOGUE_CHART_BINDING = [certificate,'a'.repeat(64),pin].join(':');
  assert.equal((await call('sort=most-reviewed')).status,503);
  db.exec('ROLLBACK TO physical; RELEASE physical');
  assert.equal((await call('sort=most-reviewed')).status,503);
  delete env.CATALOGUE_CHART_BINDING;

  const { sql, params } = discoveryBrowseQuery(parseDiscoveryBrowse(new URLSearchParams(scope)), "json_object('id',g.id)");
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).map(({ detail }) => detail);
  assert.ok(plan.some(line => /SEARCH facet USING PRIMARY KEY.*rank>/.test(line)), plan.join('\n'));
  assert.equal(plan.filter(line => /SEARCH f (?:EXISTS )?USING PRIMARY KEY.*rank=/.test(line)).length, 5, plan.join('\n'));
  assert.ok(plan.some(line => /SEARCH g USING (COVERING )?INDEX.*id=/.test(line)), plan.join('\n'));

  const witness = db.prepare("DELETE FROM facet WHERE kind='discovery-ready' AND key='co-op-v1' RETURNING *").get();
  assert.equal((await call(scope)).status, 503);
  assert.equal((await call(scope.replace('mode=co-op&', ''))).status, 200);
  insertFacet.run(witness.kind, witness.key, witness.rank, witness.game_id);
  const firstPage = await call(scope);
  const firstCursor = (await firstPage.json()).data.nextCursor;
  assert.ok(firstCursor);
  for (const changed of [
    scope.replace('1000', '100'),
    scope.replace('2022', '2021'),
    scope.replace('Nintendo+Switch', 'Nintendo+Switch+2'),
    scope.replace('Paid', 'Free'),
    scope.replace('Strategy', 'Action'),
    scope.replace('mode=co-op&', ''),
  ]) {
    const before = statements;
    const crossed = await call(changed + '&page=2&after=' + firstCursor);
    assert.equal(crossed.status, 503, changed);
    assert.equal(statements - before, 2, 'Reject mismatched filters before scanning candidates');
  }
  const reordered = scope.split('&').reverse().join('&');
  assert.equal((await call(reordered+'&page=2&after='+firstCursor)).status, 200);
  const seen = [];
  let query = scope;
  for (let page = 1; page <= 10; page++) {
    const before = statements;
    const response = await call(query);
    assert.equal(response.status, 200);
    assert.equal(statements - before, 4);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { data } = await response.json();
    assert.equal(data.page, page);
    assert.equal(data.totalIsExact, false);
    if (page === 1) assert.deepEqual(data.items, []);
    seen.push(...data.items.map(({ slug }) => slug));
    if (!data.nextCursor) break;
    assert.match(data.nextCursor, new RegExp('^' + firstPage.headers.get('X-Verdict-Catalogue-Generation') + '\\.\\d+$'));
    query = scope + '&page=' + (page + 1) + '&after=' + data.nextCursor;
  }
  assert.deepEqual(seen, ['game-68', ...games.slice(75).map(({ slug }) => slug)]);
  const reviewOnly = scope.replace('mode=co-op&', '');
  const noMode = await call(reviewOnly);
  const reviewCursor = (await noMode.json()).data.nextCursor;
  assert.ok(reviewCursor);
  assert.equal((await call(reviewOnly.replace('1000','100')+'&page=2&after='+reviewCursor)).status, 503);
  const oldModeCursor = (await (await call(scope)).json()).data.nextCursor;
  db.prepare("UPDATE browse_release SET modes=json_set(modes,'$._modeRevision',?)").run('f'.repeat(64));
  const revised = await call(scope);
  const next = (await revised.json()).data.nextCursor;
  assert.notEqual(next, oldModeCursor);
  assert.ok(next.startsWith(revised.headers.get('X-Verdict-Catalogue-Generation') + '.'));
  assert.equal((await call(scope + '&page=2&after=' + oldModeCursor)).status, 503);
  assert.equal((await call(scope + '&page=2&after=' + next)).status, 200);
  assert.equal((await call(reviewOnly)).headers.get('X-Verdict-Catalogue-Generation'),
    noMode.headers.get('X-Verdict-Catalogue-Generation'));
  assert.equal((await call(reviewOnly+'&page=2&after='+reviewCursor)).status, 200);
  db.prepare('UPDATE browse_release SET generation=? WHERE slot=1').run('e'.repeat(64));
  assert.equal((await call(scope)).status, 200);
  assert.equal((await call(scope + '&page=2&after=' + generation + '.64')).status, 503);
  assert.equal((await call(scope + '&page=2&after=' + certificate + '.64')).status, 503);
  db.prepare('INSERT INTO visibility_command VALUES (?,?,\'admin\',?,\'withdraw\',3,NULL)').run('pending', games[68].id, games[68].slug);
  assert.equal((await call(scope)).status, 503);
});
