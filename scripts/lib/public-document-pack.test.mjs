import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_BUILD_COLUMNS, matchesPurchaserOwner } from '../../src/lib/services/document-contract.ts';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { packPublicGameDocuments } from './public-document-pack.mjs';

const sample = {
  ...Object.fromEntries(GAME_BUILD_COLUMNS.map((key) => [key, null])),
  id: 'base',
  slug: 'base',
  title: 'Sample',
  has_player_sample: false,
  is_adult: false,
};
const live = {
  ...sample,
  id: '7ccd3c11-2d98-482d-a313-09827119f2fc',
  slug: 'age-of-empires-iii-definitive-edition',
  steam_app_id: 933110,
};
const pack = (records, inventory = records) =>
  packPublicGameDocuments({
    records,
    inventory,
    revision: visibilityExclusions,
  });

test('keeps every reviewed identity component off the build path without expanding live access', () => {
  assert.equal(matchesPurchaserOwner(live.steam_app_id, live.id, live.slug), true);
  for (const row of [
    live,
    { ...live, id: 'new', slug: 'new' },
    { ...live, slug: 'new', steam_app_id: 1 },
    { ...live, id: 'new', steam_app_id: null },
  ]) {
    const packed = pack([sample, row]);
    assert.deepEqual(packed.liveSlugs, [row.slug]);
    assert.deepEqual(JSON.parse(packed.data.toString()), sample);
    assert.equal(matchesPurchaserOwner(row.steam_app_id, row.id, row.slug), row === live);
  }
  assert.throws(() => pack([sample, live], [sample, { ...live, id: 'new' }]), /inventory/);
});

test('rejects projection drift, unsafe records, old exclusions and aliases before rendering', () => {
  for (const change of [
    { is_adult: true },
    { slug: 'black-myth-wu-kong' },
    { slug: 'nested/part' },
    { slug: 'a'.repeat(101) },
    { title: ' ' },
    { private_note: 'never pack' },
  ]) {
    assert.throws(() => pack([{ ...sample, ...change }]));
  }
  assert.throws(
    () =>
      packPublicGameDocuments({
        records: [sample],
        inventory: [sample],
        revision: '0'.repeat(64),
        columns: ['slug', 'id'],
      }),
    /exclusion/,
  );
});

test('requires bounded anonymous RLS and a consistent read-only snapshot before data access', async () => {
  const context = { role: 'anon', rls: true, ro: 'on', isolation: 'repeatable read', bounded: true };
  const { readPublicGameDocuments } = await import('./public-document-pack.mjs');
  const inventory = Array.from({ length: 250 }, (_, n) => ({
    id: String(n + 1).padStart(3, '0'),
    slug: 'game-' + n,
  }));
  const options = { revision: visibilityExclusions, inventory };
  const batch = inventory.map((item) => ({ item }));
  for (const change of [
    { role: 'authenticated' },
    { rls: false },
    { ro: 'off' },
    { isolation: 'read committed' },
    { bounded: false },
  ]) {
    let count = 0;
    await assert.rejects(
      readPublicGameDocuments(
        {
          unsafe: async () => {
            count++;
            return [{ ...context, ...change }];
          },
        },
        options,
      ),
      /transaction/,
    );
    assert.equal(count, 1);
  }
  const run = (first, second) => {
    const results = [[context], first, second];
    return readPublicGameDocuments({ unsafe: async () => results.shift() }, options);
  };
  assert.deepEqual(await run(batch, []), inventory);
  await assert.rejects(run(batch.slice(1), []), /Incomplete/);
  await assert.rejects(run(batch, [batch.at(-1)]), /changed/);
  await assert.rejects(run(batch, [{ item: { id: '251', slug: 'game-250' } }]), /changed/);
  await assert.rejects(run(batch.toReversed(), []), /changed/);
});

test('a fresh anonymous read must match every projected row including live-only identities', async () => {
  const { capturePublicDocuments, checkPublicDocuments } = await import('./public-document-pack.mjs');
  const context = { role: 'anon', rls: true, ro: 'on', isolation: 'repeatable read', bounded: true };
  const options = { revision: visibilityExclusions, inventory: [sample, live] };
  context.started = '1000';
  const input = [
    { item: live, signature: 'a'.repeat(64) },
    { item: sample, signature: 'b'.repeat(64) },
  ];
  const tx = (batch) => ({
    unsafe: async (sql, args) => {
      if (!args) return [context];
      assert.match(sql, /sha256.*row_to_json/);
      return batch;
    },
  });
  const { stamp, liveSlugs } = await capturePublicDocuments(tx(input), options);
  assert.deepEqual(liveSlugs, [live.slug]);
  const digest = createHash('sha256')
    .update(input.map((x) => x.signature).join(''))
    .digest('hex');
  const compact = [{ n: 2, last: sample.id, digest }];
  await assert.rejects(checkPublicDocuments(tx(compact), options, stamp), /newer public snapshot/);
  context.started = '1001';
  await checkPublicDocuments(tx(compact), options, stamp);
  await assert.rejects(
    checkPublicDocuments(tx([{ ...compact[0], n: 1 }]), options, stamp),
    /Incomplete/,
  );
  for (const change of [
    { digest: 'c'.repeat(64) },
    { digest: null },
    { digest: '' },
    { last: 'missing' },
    { n: 251 },
  ]) {
    await assert.rejects(
      checkPublicDocuments(tx([{ ...compact[0], ...change }]), options, stamp),
      /projection changed|snapshot batch/,
    );
  }
  await assert.rejects(checkPublicDocuments(tx(compact), options, undefined), /stamp/);
});

test('pilot binds only reviewed UUIDs and cannot certify a complete catalogue', async () => {
  const { capturePublicPilot, checkPublicPilot, checkPublicDocuments } =
    await import('./public-document-pack.mjs');
  const item = { ...sample, id: '00000000-0000-4000-8000-000000000001' };
  const options = { revision: visibilityExclusions, inventory: [item] };
  const context = {
    role: 'anon',
    rls: true,
    ro: 'on',
    isolation: 'repeatable read',
    bounded: true,
    started: '1000',
  };
  const signature = 'b'.repeat(64);
  let calls = 0;
  const tx = {
    unsafe: async (sql, args) => {
      calls++;
      if (!args) return [context];
      assert.match(
        sql,
        /current_players IS NOT NULL AND players_updated_at IS NOT NULL\) AS has_player_sample/,
      );
      assert.doesNotMatch(sql, /"(?:current_players|players_updated_at|peak_players_24h|momentum)"/);
      assert.match(sql, /WHERE id IN [(][$]1::uuid[)] ORDER BY id LIMIT 12/);
      assert.deepEqual(args, [item.id]);
      if (sql.includes('string_agg'))
        return [{ n: 1, last: item.id, digest: createHash('sha256').update(signature).digest('hex') }];
      return [{ item, signature }];
    },
  };
  for (const inventory of [
    [],
    [sample],
    Array.from({ length: 13 }, (_, i) => ({ ...item, slug: 'test-' + i })),
  ]) {
    await assert.rejects(capturePublicPilot(tx, { ...options, inventory }), /inventory/);
  }
  assert.equal(calls, 0);
  const { stamp } = await capturePublicPilot(tx, options);
  assert.equal(calls, 2);
  await assert.rejects(checkPublicPilot(tx, options, stamp), /newer/);
  context.started = '1001';
  await checkPublicPilot(tx, options, stamp);
  await assert.rejects(
    checkPublicPilot(tx, { ...options, inventory: [{ ...item, slug: 'other' }] }, stamp),
    /changed/,
  );
  await assert.rejects(
    checkPublicDocuments(
      {
        unsafe: async (sql, args) =>
          args
            ? [{ n: 1, last: item.id, digest: createHash('sha256').update(signature).digest('hex') }]
            : [context],
      },
      options,
      stamp,
    ),
    /changed/,
  );
  await assert.rejects(
    capturePublicPilot(tx, { ...options, inventory: [{ ...item, slug: 'other' }] }),
    /changed/,
  );
  item.is_adult = null;
  await assert.rejects(capturePublicPilot(tx, options), /public/);
});

test('two-studio pilot rejects alias drift, truncation and a games-only proof', async () => {
  const { capturePublicPilot, checkPublicPilot } = await import('./public-document-pack.mjs');
  const inventory = ['knights-and-bikes', 'edenwound'].map((slug, i) => ({
    ...sample,
    slug,
    id: '00000000-0000-4000-8000-00000000000' + (i + 1),
    developer: ['Foam Sword', 'NoEye-Soft'][i],
    cover_image: 'cover',
  }));
  const options = { revision: visibilityExclusions, inventory, studios: ['noeye-soft', 'foam-sword'] };
  const context = {
    role: 'anon',
    rls: true,
    ro: 'on',
    isolation: 'repeatable read',
    bounded: true,
    started: '1000',
  };
  const signature = 'b'.repeat(64);
  let candidates = inventory;
  const tx = {
    unsafe: async (sql, args) => {
      if (!args) return [context];
      if (sql.includes('ILIKE')) {
        assert.match(sql, /LIMIT 13$/);
        assert.deepEqual(args, ['%f%o%a%m%s%w%o%r%d%', '%n%o%e%y%e%s%o%f%t%']);
        return candidates;
      }
      if (sql.includes('string_agg'))
        return [
          {
            n: 2,
            last: inventory[1].id,
            digest: createHash('sha256').update(signature.repeat(2)).digest('hex'),
          },
        ];
      return inventory.map((item) => ({ item, signature }));
    },
  };
  const { stamp, studio } = await capturePublicPilot(tx, options);
  assert.deepEqual(JSON.parse(studio.data).studios, ['foam-sword', 'noeye-soft']);
  const gamesOnly = await capturePublicPilot(tx, { ...options, studios: undefined });
  context.started = '1001';
  await checkPublicPilot(tx, options, stamp);
  await assert.rejects(checkPublicPilot(tx, options, gamesOnly.stamp), /changed/);
  await assert.rejects(capturePublicPilot(tx, { ...options, studios: ['other'] }), /scope/);
  candidates = [...inventory, { id: 'other', developer: 'No.Eye Soft' }];
  await assert.rejects(checkPublicPilot(tx, options, stamp), /membership/);
  await assert.rejects(capturePublicPilot(tx, options), /membership/);
  candidates = inventory.slice(1);
  await assert.rejects(checkPublicPilot(tx, options, stamp), /Missing/);
  candidates = Array(13).fill(inventory[0]);
  await assert.rejects(checkPublicPilot(tx, options, stamp), /limit/);
});

test('raw reads produce the same build input across player updates but preserve ownership and first or lost observations', () => {
  const { has_player_sample, ...row } = sample;
  assert.equal(has_player_sample, false);
  const first = {
    ...row,
    steam_app_id: 12,
    current_players: 0,
    players_updated_at: '2026-12-26T10:00:00Z',
    peak_players_24h: 1,
    momentum: 0,
  };
  const next = {
    ...first,
    current_players: 99,
    players_updated_at: '2026-12-27T10:00:00Z',
    momentum: 0.4,
    peak_players_24h: 210,
  };
  const stable = pack([first]);
  assert.deepEqual(pack([next]), stable);
  assert.deepEqual(JSON.parse(stable.data.toString()), {
    ...row,
    steam_app_id: 12,
    has_player_sample: true,
  });
  for (const change of [
    { players_updated_at: null },
    { current_players: null },
    { steam_app_id: 13 },
    { price_current: 20 },
    { review_count: 30 },
    { developer: 'Other' },
    { title: 'Different' },
  ]) {
    assert.notEqual(pack([{ ...first, ...change }]).fingerprint, stable.fingerprint);
  }
  for (const change of [
    { private_note: 'reject' },
    { momentum: undefined },
    { has_player_sample: true },
  ]) {
    assert.throws(() => pack([{ ...first, ...change }]), /Projection mismatch/);
  }
});

test('one full capture supplies studio cards and game pages with a shared drift check', async () => {
  const { capturePublicDocuments, checkPublicDocuments } = await import('./public-document-pack.mjs');
  const options = { revision: visibilityExclusions, inventory: [sample, live], studios: ['studio'] };
  const context = {
    role: 'anon',
    rls: true,
    ro: 'on',
    isolation: 'repeatable read',
    bounded: true,
    started: '1000',
  };
  const input = [live, sample].map((item, i) => ({
    item: { ...item, developer: 'Studio' },
    signature: String(i).repeat(64),
  }));
  let reads = 0;
  const digest = createHash('sha256')
    .update(input.map((x) => x.signature).join(''))
    .digest('hex');
  const tx = {
    unsafe: async (sql, args) => {
      if (!args) return [context];
      reads++;
      return sql.includes('string_agg') ? [{ n: 2, last: sample.id, digest }] : input;
    },
  };
  const pending = capturePublicDocuments(tx, options);
  options.studios[0] = 'other';
  const { studio, stamp, liveSlugs } = await pending;
  assert.equal(reads, 1);
  assert.deepEqual(liveSlugs, [live.slug]);
  const result = JSON.parse(studio.data);
  assert.deepEqual(result.studios, ['studio']);
  assert.deepEqual(result.rows.map((row) => row.slug).sort(), [sample.slug, live.slug].sort());
  assert.ok(result.rows.every((row) => !Object.hasOwn(row, 'has_player_sample')));
  context.started = '1001';
  await checkPublicDocuments(tx, { ...options, studios: ['studio'] }, stamp);
  assert.equal(reads, 2);
  for (const studios of [undefined, ['other'], ['studio', 'new']]) {
    await assert.rejects(checkPublicDocuments(tx, { ...options, studios }, stamp), /projection changed/);
  }
  for (const studios of [[], ['duplicate', 'duplicate'], ['../bad']]) {
    await assert.rejects(capturePublicDocuments(tx, { ...options, studios }), /studio build scope/);
  }
  assert.equal(reads, 5);
});

test('selected refresh reproduces a full capture, requires independent recheck and keeps scopes separate', async () => {
  const {
    captureSelectedDocuments,
    checkSelectedDocuments,
    refreshSelectedGames,
    checkPublicDocuments,
    checkPublicPilot,
  } = await import('./public-document-pack.mjs');
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const ctx = (started) => [
    { role: 'anon', rls: true, ro: 'on', bounded: true, isolation: 'repeatable read', started },
  ];
  const page = Array.from({ length: 54 }, (_, i) => ({
    item: { ...sample, id: 'aaaaaaaa-bbbb-cccc-dddd-' + String(i).padStart(12, '0'), slug: 'test-' + i },
    signature: hash(String(i)),
  }));
  const options = { revision: visibilityExclusions, inventory: page.map(({ item }) => item) };
  const base = { ctx: ctx('100'), page };
  const pin = hash(JSON.stringify(base));
  const current = structuredClone(page);
  current[0].item.title = 'Updated';
  current[0].signature = hash('new');
  const delta = {
    ctx: ctx('200'),
    page: current.map(({ item, signature }, i) => ({ item: i ? { id: item.id } : item, signature })),
  };
  const refresh = (snapshot, digest = pin) => refreshSelectedGames(options, base, digest, snapshot);
  const updated = await refresh(delta);
  assert.equal(updated.reused, 53);
  assert.equal(updated.baselineDigest, hash(JSON.stringify({ ctx: delta.ctx, page: current })));
  const tx = (time, rows = current) => ({
    unsafe: async (sql, args) => {
      if (!args) return ctx(time);
      assert.match(sql, /WHERE id IN .* ORDER BY id LIMIT 54/);
      assert.deepEqual(
        args,
        options.inventory.map((row) => row.id),
      );
      return sql.includes('string_agg')
        ? [
            {
              n: rows.length,
              last: rows.at(-1).item.id,
              digest: hash(rows.map((r) => r.signature).join('')),
            },
          ]
        : rows;
    },
  });
  const captured = await captureSelectedDocuments(tx('200'), options);
  assert.deepEqual(captured.stamp, updated.stamp);
  assert.deepEqual(captured.data, updated.data);
  assert.equal(captured.fingerprint, updated.fingerprint);
  await checkSelectedDocuments(tx('201'), options, updated.stamp);
  await assert.rejects(checkSelectedDocuments(tx('200'), options, updated.stamp), /newer/);
  await assert.rejects(checkSelectedDocuments(tx('201', page), options, updated.stamp), /changed/);
  await assert.rejects(checkPublicPilot(tx('201'), options, updated.stamp), /inventory/);
  await assert.rejects(
    checkPublicDocuments(
      {
        unsafe: async (sql, args) =>
          args
            ? [
                {
                  n: 54,
                  last: page.at(-1).item.id,
                  digest: hash(current.map((row) => row.signature).join('')),
                },
              ]
            : ctx('201'),
      },
      options,
      updated.stamp,
    ),
    /changed/,
  );
  await assert.rejects(
    captureSelectedDocuments(null, { ...options, inventory: [...options.inventory, live] }),
    /inventory/,
  );
  await assert.rejects(refresh(delta, 'wrong'), /Untrusted/);
  for (const mutate of [
    (x) => x.page.pop(),
    (x) => x.page.reverse(),
    (x) => (x.ctx[0].rls = false),
    (x) => (x.ctx[0].started = '100'),
    (x) => (x.page[0].item.is_adult = true),
    (x) => (x.page[0].item.slug = 'changed'),
    (x) => (x.page[0].signature = page[0].signature),
    (x) => (x.page[1].signature = hash('unexpected')),
    (x) => (x.page[1].item.title = 'unbound'),
  ]) {
    const changed = structuredClone(delta);
    mutate(changed);
    await assert.rejects(refresh(changed));
  }
});

test('full refresh reuses only pinned rows and binds live-only identities and studio cards', async () => {
  const { refreshPublicDocuments, capturePublicDocuments, checkPublicDocuments } =
    await import('./public-document-pack.mjs');
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const initial = Array.from({ length: 250 }, (_, i) => ({
    ...sample, id: String(i).padStart(4, '0'), slug: 'game-' + i,
  })).concat(live);
  const scope = { inventory: initial, revision: visibilityExclusions, studios: ['example'] };
  const tx = (started, rows, edit = () => {}) => ({
    async unsafe(sql, args) {
      if (!args) return [{ role: 'anon', ro: 'on', isolation: 'repeatable read', bounded: true, rls: true, started }];
      const offset = sql.includes('WHERE id >') ? 250 : 0;
      if (offset) assert.equal(args[0], rows[offset - 1].id);
      const delta = sql.includes('WITH page AS MATERIALIZED');
      if (delta) {
        assert.equal(typeof args.at(-1), 'string');
        assert.ok(sql.includes('$' + args.length + '::text::jsonb ->> id::text'));
      }
      const known = delta ? JSON.parse(args.at(-1)) : {};
      const batch = rows.slice(offset, offset + 250).map(item => ({
        id: item.id, signature: hash(item), item: known[item.id] === hash(item) ? null : item,
      }));
      if (sql.includes('string_agg')) {
        const response = {
          n: batch.length, last: batch.at(-1)?.id ?? null,
          digest: createHash('sha256').update(batch.map(row => row.signature).join('')).digest('hex'),
          changes: batch.filter(row => row.item !== null),
        };
        edit(response, offset);
        return [response];
      }
      return batch;
    },
  });
  const base = await refreshPublicDocuments(tx(1, initial), scope);
  assert.equal(base.reused, 0);
  const changed = structuredClone(initial);
  changed[249].title = 'Updated';
  changed[250].title = 'New live title';
  const refresh = (session, digest = base.baselineDigest) =>
    refreshPublicDocuments(session, scope, base.baseline, digest);
  const result = await refresh(tx(2, changed));
  assert.equal(result.reused, 249);
  const full = await capturePublicDocuments(tx(2, changed), scope);
  assert.deepEqual(result.stamp, full.stamp);
  assert.deepEqual(result.data, full.data);
  assert.deepEqual(result.studio, full.studio);
  assert.deepEqual(result.liveSlugs, [live.slug]);
  await checkPublicDocuments(tx(3, changed), scope, result.stamp);
  await assert.rejects(checkPublicDocuments(tx(3, initial), scope, result.stamp), /changed/);
  await assert.rejects(refresh(tx(1, initial)), /newer/);
  await assert.rejects(refresh(null, 'wrong'), /Untrusted/);
  await assert.rejects(refresh(tx(2, initial.slice(0, -1))), /Incomplete/);
  for (const mutate of [
    page => page.n--,
    page => { page.last = 'wrong'; },
    page => { page.digest = 'f'.repeat(64); },
    page => page.changes.pop(),
    page => page.changes.push(page.changes[0]),
    page => { page.changes[0].id = 'unknown'; },
    page => { page.changes[0].signature = 'f'.repeat(64); },
    page => { page.changes[0].item = initial[0]; },
    page => { page.changes[0].item = null; },
    page => { page.changes[0].item = { ...changed[249], is_adult: true }; },
  ]) {
    await assert.rejects(refresh(tx(2, changed, (page, offset) => { if (!offset) mutate(page); })));
  }
  // Shift the page boundary by adding an identity, rename another and
  // remove the old last row. Only the two changed identities need bodies.
  const moved = [{ ...sample, id: '0000a', slug: 'added' }, ...initial.slice(0, -1)]
    .sort((a, b) => a.id < b.id ? -1 : 1);
  moved[249] = { ...moved[249], slug: 'renamed' };
  const admitted = { ...scope, inventory: [...moved].reverse() };
  const delta = await refreshPublicDocuments(tx(3, moved), admitted, base.baseline, base.baselineDigest);
  assert.equal(delta.reused, 249);
  assert.deepEqual(delta.liveSlugs, []);
  const fresh = await capturePublicDocuments(tx(3, moved), admitted);
  assert.deepEqual(delta.stamp, fresh.stamp);
  assert.deepEqual(delta.data, fresh.data);
  assert.deepEqual(delta.studio, fresh.studio);
  await checkPublicDocuments(tx(4, moved), admitted, delta.stamp);
  await assert.rejects(refresh(tx(3, moved)));
  await assert.rejects(refreshPublicDocuments(tx(3, initial), admitted, base.baseline, base.baselineDigest));
  const smaller = initial.slice(0, 250);
  const exact = await refreshPublicDocuments(tx(3, smaller), { ...scope, inventory: smaller },
    base.baseline, base.baselineDigest);
  assert.equal(exact.reused, 250);
  assert.equal(exact.baseline.rows.length, 250);
  base.baseline.rows[0].item.title = 'Modified';
  await assert.rejects(refresh(null), /Untrusted/);
});

test('PostgreSQL renewal preserves byte parity through RLS removal, insertion and rename', async t => {
  const { createRequire } = await import('node:module');
  let PGlite;
  try { ({ PGlite } = createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return t.skip('Optional disposable PostgreSQL fixture requires @electric-sql/pglite');
  }
  const { refreshPublicDocuments, checkPublicDocuments } = await import('./public-document-pack.mjs');
  const db = new PGlite();
  t.after(() => db.close());
  const columns = GAME_BUILD_COLUMNS.filter(c => c !== 'has_player_sample')
    .map(c => '"' + c + '" ' + ({ id: 'uuid primary key', slug: 'text', title: 'text',
      is_adult: 'boolean', steam_app_id: 'bigint' }[c] ?? 'jsonb'));
  await db.exec('CREATE ROLE anon; CREATE TABLE games(' + columns.join(',') +
    ',current_players int, players_updated_at timestamptz, visible boolean default true);' +
    'ALTER TABLE games ENABLE ROW LEVEL SECURITY; GRANT SELECT ON games TO anon;' +
    'CREATE POLICY visible_games ON games FOR SELECT TO anon USING(visible)');
  const id = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
  const before = Array.from({ length: 251 }, (_, i) => ({ id: id(i + 1), slug: 'game-' + i }));
  await db.query("INSERT INTO games (id,slug,title,is_adult) SELECT id,slug,'Example',false " +
    'FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,slug text)', [JSON.stringify(before)]);
  const read = async fn => {
    await db.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL ROLE anon; SET LOCAL statement_timeout='1200ms'");
    try {
      return await fn({ unsafe: async (sql, args = []) => (await db.query(sql, args)).rows });
    } finally { await db.exec('ROLLBACK'); }
  };
  const scope = { inventory: before, revision: visibilityExclusions };
  const first = await read(tx => refreshPublicDocuments(tx, scope));
  await db.query('UPDATE games SET visible=false WHERE id=$1', [id(251)]);
  await db.query("UPDATE games SET slug='changed' WHERE id=$1", [id(249)]);
  await db.query("INSERT INTO games(id,slug,title,is_adult) VALUES($1,'added','New',false)", [id(0)]);
  const renew = target => read(tx => refreshPublicDocuments(tx, target, first.baseline, first.baselineDigest));
  await assert.rejects(renew(scope));
  const updated = { ...scope, inventory: [{ id: id(0), slug: 'added' }, ...before.slice(0, 250)
    .map(r => r.id === id(249) ? { ...r, slug: 'changed' } : r)] };
  const next = await renew(updated);
  const { boundedProjection } = await import('./catalogue-hosted-source.mjs');
  const meter = { limit: 1000000, bytes: 0 };
  const measured = (tx, m) => ({ unsafe: (sql, args) => /row_to_json|json_agg/i.test(sql)
    ? boundedProjection(tx, m, sql, args) : tx.unsafe(sql, args) });
  const limited = await read(tx => refreshPublicDocuments(measured(tx, meter), updated, first.baseline, first.baselineDigest));
  assert.equal(limited.reused, 249);
  assert.deepEqual(limited.data, next.data);
  const small = meter.bytes;
  const rebuilt = await read(tx => refreshPublicDocuments(measured(tx, meter), updated));
  assert.deepEqual(rebuilt.data, next.data);
  assert.deepEqual(rebuilt.manifest, next.manifest);
  assert.equal(rebuilt.stamp.digest, next.stamp.digest);
  assert.ok(small > 0 && meter.bytes > 2 * small);
  const tooSmall = { limit: 100, bytes: 0 };
  await assert.rejects(read(tx => refreshPublicDocuments(measured(tx, tooSmall), updated)), /Read budget/);
  assert.equal(tooSmall.bytes, 0);
  const full = await read(tx => refreshPublicDocuments(tx, updated));
  assert.equal(next.reused, 249);
  assert.deepEqual(next.manifest, full.manifest);
  assert.deepEqual(next.data, full.data);
  assert.equal(next.stamp.digest, full.stamp.digest);
  assert(!next.baseline.rows.some(row => row.item.id === id(251)));
  await read(tx => checkPublicDocuments(tx, updated, next.stamp));
  await db.query('UPDATE games SET visible=false WHERE id=$1', [id(100)]);
  await assert.rejects(read(tx => checkPublicDocuments(tx, updated, next.stamp)));
  const extra = Array.from({ length: 500 }, (_, i) => ({ id: id(i + 252), slug: 'extra-' + i }));
  await db.query("INSERT INTO games (id,slug,title,is_adult) SELECT id,slug,'Extra',false " +
    'FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,slug text)', [JSON.stringify(extra)]);
  const bound = { ...updated, inventory: [...updated.inventory.filter(x => x.id !== id(100)), ...extra] };
  const grouped = await read(tx => refreshPublicDocuments(tx, bound));
  const usage = { limit: 1000000, bytes: 0 };
  const ranges = [];
  await read(tx => {
    const metered = measured(tx, usage);
    return checkPublicDocuments({ unsafe(sql, args) {
      if (sql.includes('FROM public.games')) {
        assert.equal(sql.match(/FROM public.games/g).length, 1);
        ranges.push(Number(/LIMIT (\d+)/.exec(sql)[1]));
      }
      return metered.unsafe(sql,args);
    } }, bound, grouped.stamp);
  });
  // Exactly 750 records includes the final empty sentinel. The expanded
  // inventory below also checks insertion after that sentinel.
  assert.deepEqual(ranges,[250,500,250]);
  assert.ok(usage.bytes > 0 && usage.bytes < 1000);
  await db.query("UPDATE games SET developer='true'::jsonb WHERE id=$1", [id(504)]);
  await assert.rejects(read(tx => checkPublicDocuments(tx, bound, grouped.stamp)), /changed/);
  await db.query("UPDATE games SET developer=NULL WHERE id=$1", [id(504)]);
  await db.query("INSERT INTO games(id,slug,title,is_adult) VALUES($1,'last','Last',false)", [id(900)]);
  await assert.rejects(read(tx => checkPublicDocuments(tx, bound, grouped.stamp)), /changed/);
  const expanded = { ...bound, inventory: [...bound.inventory, { id: id(900), slug: 'last' }] };
  const admitted = await read(tx => refreshPublicDocuments(tx, expanded));
  await read(tx => checkPublicDocuments(tx, expanded, admitted.stamp));
  // An exact multiple can also place the terminal empty page inside a pair.
  const tail = Array.from({length:249}, (_, i) => ({id:id(901+i),slug:'tail-'+i}));
  await db.query("INSERT INTO games (id,slug,title,is_adult) SELECT id,slug,'Tail',false " +
    'FROM jsonb_to_recordset($1::jsonb) AS r(id uuid,slug text)', [JSON.stringify(tail)]);
  const paired = {...expanded, inventory:[...expanded.inventory,...tail]};
  assert.equal(paired.inventory.length,1000);
  const atLimit = await read(tx => refreshPublicDocuments(tx,paired));
  await read(tx => checkPublicDocuments(tx,paired,atLimit.stamp));
  await db.query("INSERT INTO games(id,slug,title,is_adult) VALUES($1,'after','After',false)",[id(2000)]);
  await assert.rejects(read(tx => checkPublicDocuments(tx,paired,atLimit.stamp)), /changed/);
  await db.query('DELETE FROM games WHERE id>$1',[id(900)]);
  await db.query('UPDATE games SET visible=false WHERE id=$1', [id(249)]);
  await assert.rejects(read(tx => checkPublicDocuments(tx, expanded, admitted.stamp)), /changed/);
});
