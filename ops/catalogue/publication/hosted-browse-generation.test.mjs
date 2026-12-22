import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../edge/precomputed-browse-worker.mjs';
import { createBrowseOrderReader, publishHostedBrowse } from './hosted-browse-generation.mjs';

test('publishes a verified release, rolls the lease forward and rejects a changed visibility certificate', async t => {
  const storage = new DatabaseSync(':memory:');
  const start = Date.parse('2026-12-03T12:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  t.after(() => storage.close());
  storage.exec('CREATE TABLE game (id TEXT PRIMARY KEY, slug TEXT, detail TEXT)');
  const id = '3d1931b3-14bf-4c68-8c77-207b819bc4b2';
  const identity = { id, slug: 'hades' };
  const publishedCover = { id: 1145360, observedAt: start - 2000,
    value: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145360/library_600x900_2x.jpg' };
  storage.prepare('INSERT INTO game VALUES (?,?,?)').run(id, identity.slug, JSON.stringify({ ...identity, steam_app_id: 1145360,
    cover_image: publishedCover.value, published_metadata: { cover_image: publishedCover, steam_review_summary: { value: 123 } } }));
  const db = { prepare(sql) { return { bind(...parameters) {
    const all = async () => ({ success: true, meta: { rows_read: 2, rows_written: sql.startsWith('CREATE') ? 2 : 1 },
      results: storage.prepare(sql).all(...parameters).map(row => ({ ...row })) });
    return { all, first: async () => (await all()).results[0] ?? null };
  } }; }, batch: async statements => Promise.all(statements.map(x => x.all())) };
  let generation = 'a'.repeat(64);
  let healthy = true;
  const options = { db, readFence: async () => ({ generation, epoch: 0, denied: [] }),
    quota: async () => ({ plan: 'free', scope: 'account' }),
    hold: async ({ batchSha256, writes }) => healthy ? { batchSha256, rows: writes, deadline: Date.now() + 60_000 } : null,
    rank: games => ['relevance', 'recently-added', 'newest', 'top-rated', 'upcoming'].map(sort => ({
      sort, identities: games.map(({ id, slug }) => ({ id, slug })), exact: true,
    })) };
  const checked = await publishHostedBrowse({ ...options, apply: false });
  assert.equal(checked.outcome, 'browse-generation-verified');
  assert.equal(storage.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'browse_release'").get().count, 0);
  const first = await publishHostedBrowse({ ...options, apply: true });
  assert.equal(first.generation, checked.generation);
  assert.equal((await publishHostedBrowse({ ...options, apply: true })).outcome, 'browse-generation-current');
  const rate = { limit: async () => ({ success: true }) };
  const origin = 'https://browse.account.workers.dev';
  const key = 'c'.repeat(64);
  const bind = { BROWSE_ROLLING: '1', BROWSE_EXTENDED: '1', CATALOGUE_SERVICE_ORIGIN: origin, PROBE_KEY: key, CATALOGUE: db,
    CATALOGUE_BURST: rate, CATALOGUE_CLIENT_BURST: rate, VISIBILITY: { prepare: () => ({ bind: certificate => ({
      first: async () => certificate === generation ? { permitted: 1 } : null,
    }) }) }, READ_ADMISSION: { getByName: () => ({ reserve: async (_lane, startOfDay) => ({ ok: true, start: startOfDay, hold: 1000 }) }) } };
  const read = (page, expected, sort = 'recently-added') => worker.fetch(new Request(`${origin}/api/internal/catalogue?sort=${sort}&page=${page}`, {
    headers: { Authorization: `Bearer ${key}`, ...(expected && { 'X-Verdict-Catalogue-Generation': expected }) },
  }), bind);
  const live = await read(1, first.generation);
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('x-verdict-catalogue-expires'), String(first.expiresAt));
  assert.deepEqual((await live.json()).data.items, [{ ...identity, publishedCover }]);
  assert.deepEqual((await (await read(2)).json()).data.items, []);
  assert.equal((await read(1, null, 'newest')).status, 503);
  assert.equal((await read(1, null, 'upcoming')).status, 400);
  bind.BROWSE_UPCOMING_FALLBACK = '1';
  assert.equal((await read(1, null, 'upcoming')).status, 200);

  const validOrder = async sort => ({ sort, observedAt: Date.now(), ids: [id], totalIsExact: true });
  const staleOrder = async sort => ({ ...await validOrder(sort), observedAt: Date.now() - 16 * 60_000 });
  await assert.rejects(publishHostedBrowse({ ...options, apply: false, readOrder: staleOrder }), /stale or inconsistent/);
  assert.equal((await publishHostedBrowse({ ...options, apply: true, readOrder: staleOrder })).outcome, 'browse-extra-deferred');
  const partial = await publishHostedBrowse({ ...options, apply: true, readOrder: async sort => {
    if (sort === 'newest') throw Object.assign(new Error('Unavailable'), { status: 503 });
    return { ...await validOrder(sort), observedAt: Date.now() + 600 };
  } });
  assert.deepEqual(partial.extraDeferred, { newest: 'source-http-503' });
  assert.equal((await read(1, partial.generation, 'top-rated')).status, 200);
  assert.equal((await read(1, partial.generation, 'newest')).status, 503);
  const qualified = await publishHostedBrowse({ ...options, apply: true, readOrder: validOrder });
  assert.equal(qualified.modes.newest.qualified, true);
  assert.equal((await read(1, qualified.generation, 'newest')).status, 200);

  generation = 'b'.repeat(64);
  assert.equal((await read(1)).status, 503);
  t.mock.timers.tick(6 * 3_600_000);
  healthy = false;
  await assert.rejects(publishHostedBrowse({ ...options, apply: true }), /write hold unavailable/);
  assert.equal(storage.prepare('SELECT generation FROM browse_release WHERE slot=1').get().generation, qualified.generation);
  healthy = true;
  const successor = await publishHostedBrowse({ ...options, apply: true });
  assert.ok(successor.expiresAt > first.expiresAt);
  assert.equal((await read(1, first.generation)).status, 409);
  assert.equal((await read(1, successor.generation)).status, 200);
  const retained = storage.prepare('SELECT DISTINCT generation FROM browse_release_page').all().map(row => row.generation);
  assert.ok(retained.includes(qualified.generation) && retained.includes(successor.generation));
  t.mock.timers.tick(24 * 3_600_000);
  assert.equal((await read(1)).status, 503);
});

test('reads the canonical protected Browse adapter without following redirects or accepting cacheable responses', async () => {
  const key = 'b'.repeat(64);
  const success = createBrowseOrderReader(key, async (url, options) => {
    assert.equal(url, 'https://www.verdict.games/api/internal/catalogue-browse-order?sort=newest');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    return Response.json({ success: true, data: { sort: 'newest' } }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
  assert.deepEqual(await success('newest'), { sort: 'newest' });
  const cached = createBrowseOrderReader(key, async () => Response.json({ success: true }));
  await assert.rejects(cached('top-rated'), /source did not verify/);
});

test('lost Browse activation stops once and next invocation verifies committed bytes without writes', async t => {
  const storage = new DatabaseSync(':memory:');
  t.after(() => storage.close());
  storage.exec('CREATE TABLE game (id TEXT PRIMARY KEY, slug TEXT, detail TEXT)');
  const item = { id: '3d1931b3-14bf-4c68-8c77-207b819bc4b2', slug: 'hades' };
  storage.prepare('INSERT INTO game VALUES (?,?,?)').run(item.id, item.slug, JSON.stringify(item));
  const fence = { generation: 'a'.repeat(64), epoch: 4, denied: [] };
  let stage, writes = 0, activations = 0, sourcePages = 0, lost = true;
  const db = {
    prepare(sql) {
      return { bind(...values) {
        const all = async () => {
          if (sql.startsWith('SELECT id,slug,detail')) sourcePages++;
          const results = storage.prepare(sql).all(...values).map(row => ({...row}));
          if (sql.startsWith('INSERT INTO browse_release(')) {
            activations++;
            if (lost) throw new DOMException('Lost activation response', 'TimeoutError');
          }
          return { results, meta: { rows_written: 1 } };
        };
        return { all, first: async () => (await all()).results[0] ?? null };
      } };
    },
    async batch(statements) {
      writes++;
      return Promise.all(statements.map(s => s.all()));
    },
  };
  const options = { db, apply: true, clock: () => Date.UTC(2026,11,22,3), stage: label => { stage = label; },
    readFence: async () => fence, quota: async () => ({ plan:'free', scope:'account' }),
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows:writes, deadline:Date.UTC(2026,11,22,4) }),
    rank: games => ['relevance','recently-added','upcoming'].map(sort => ({ sort, identities: games, exact:true })),
    readOrder: async sort => ({sort, ids:[item.id], totalIsExact:true, observedAt:Date.UTC(2026,11,22,3)}) };
  await assert.rejects(publishHostedBrowse(options), { name:'TimeoutError' });
  assert.equal(stage,'activate release pointer');
  assert.equal(activations,1);
  const before = writes;
  lost = false;
  const committed = storage.prepare('SELECT generation FROM browse_release').get();
  const resumed = await publishHostedBrowse({...options, readOrder: () => assert.fail('re-read qualified orders')});
  assert.equal(resumed.generation,committed.generation);
  assert.equal(resumed.outcome,'browse-generation-current');
  assert.equal(stage,'committed page verification');
  let reads = 0;
  await assert.rejects(publishHostedBrowse({...options,readFence: async () => ++reads === 1 ? fence :
    {...fence, denied:[item.id]}}), /visibility moved/);
  await assert.rejects(publishHostedBrowse({...options,readFence: async () => ({...fence,epoch:5})}), /Committed Browse pages/);
  storage.exec("UPDATE browse_release_page SET body='{}' WHERE mode='newest'");
  await assert.rejects(publishHostedBrowse(options), /Committed Browse pages/);
  assert.equal(sourcePages,1);
  assert.equal(activations,1);
  assert.equal(writes,before);
});

test('an interrupted page batch resumes only missing pages and stops on conflicting bytes before any hold', async t => {
  const storage = new DatabaseSync(':memory:');
  t.after(() => storage.close());
  storage.exec('CREATE TABLE game (id TEXT PRIMARY KEY, slug TEXT, detail TEXT)');
  const insert = storage.prepare('INSERT INTO game VALUES (?,?,?)');
  for (let i = 0; i < 125; i++) {
    const id = '3d1931b3-14bf-4c68-8c77-' + String(i).padStart(12, '0');
    const slug = 'example-' + i;
    insert.run(id, slug, JSON.stringify({ id, slug }));
  }
  const writes = [], holds = [];
  const db = {
    prepare(sql) {
      return { bind(...values) {
        const all = async () => {
          if (sql.startsWith('INSERT INTO browse_release_page')) writes.push(values.slice(1,3));
          return { results: storage.prepare(sql).all(...values).map(row => ({...row})), meta:{ rows_written:1 } };
        };
        return { all, first: async () => (await all()).results[0] ?? null };
      } };
    },
    async batch(statements) {
      const result = await Promise.all(statements.map(s => s.all()));
      if (writes.length === 8) throw new DOMException('Missing batch response', 'TimeoutError');
      return result;
    },
  };
  const now = Date.UTC(2026,11,22,3);
  const options = { db, apply:true, clock:() => now,
    readFence:async () => ({generation:'a'.repeat(64),epoch:4,denied:[]}),
    quota:async () => ({plan:'free',scope:'account'}),
    hold:async ({batchSha256,writes}) => {
      holds.push(writes);
      return { batchSha256,rows:writes,deadline:now+60000 };
    },
    rank:games => ['relevance','recently-added'].map(sort => ({sort,identities:games,exact:true})) };
  await assert.rejects(publishHostedBrowse(options), {name:'TimeoutError'});
  assert.equal(writes.length,8);
  assert.equal(storage.prepare('SELECT count(*) AS n FROM browse_release').get().n,0);
  const before = holds.length;
  storage.exec("SAVEPOINT conflict; UPDATE browse_release_page SET body='{}' WHERE page=2");
  await assert.rejects(publishHostedBrowse(options), /Conflicting staged Browse page/);
  assert.equal(holds.length,before);
  storage.exec('ROLLBACK TO conflict; RELEASE conflict');
  assert.equal((await publishHostedBrowse(options)).outcome,'browse-generation-published');
  assert.equal(writes.length,10);
  assert.equal(new Set(writes.map(pair => JSON.stringify(pair))).size,10);
});
