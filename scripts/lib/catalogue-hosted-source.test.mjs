import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { anonymousRead, connectionOptions, inventoryFor, restoreSource, sealSource } from './catalogue-hosted-source.mjs';

test('encrypted source cannot be substituted, truncated or restored after retention', () => {
  const secret = randomBytes(32).toString('hex');
  const baseline = { started: Date.now() * 1000, rows: [{ item: { title: 'Private checkpoint' } }] };
  const record = { baseline, pinnedDigest: createHash('sha256').update(JSON.stringify(baseline)).digest('hex') };
  const bytes = sealSource(record, secret);
  assert.deepEqual(restoreSource(bytes, secret), record);
  assert.equal(bytes.includes('Private checkpoint'), false);
  assert.throws(() => restoreSource(bytes, secret, Date.now() + 49 * 3600000));
  assert.throws(() => restoreSource(bytes, randomBytes(32).toString('hex')));
  assert.throws(() => restoreSource(bytes.subarray(1), secret));
  assert.throws(() => restoreSource(sealSource({ ...record, pinnedDigest: 'x' }, secret), secret));
  bytes[18] ^= 1;
  assert.throws(() => restoreSource(bytes, secret));
});

test('database binding refuses other projects and ignores URL options that would weaken TLS', () => {
  const id = 'a'.repeat(20);
  const url = 'postgresql://postgres.' + id + ':secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=disable';
  const ca = '-----BEGIN CERTIFICATE-----';
  assert.throws(() => connectionOptions(url, id));
  const options = connectionOptions(url, id, ca);
  assert.equal(options.ssl.ca, ca);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.prepare, false);
  assert.throws(() => connectionOptions(url, 'b'.repeat(20), ca));
  assert.throws(() => connectionOptions(url.replace('.com', '.com.example.com'), id, ca));
});

test('source admission fails before data access without active RLS and a read only role', async () => {
  let called = false;
  for (const row of [{role:'anon',rls:false,ro:'on'}, {role:'postgres',rls:true,ro:'on'}, {role:'anon',rls:true,ro:'off'}]) {
    await assert.rejects(anonymousRead({ begin: (_, run) => run({unsafe: async () => [row]}) },
      {}, () => { called = true; }), /Unsafe reader/);
  }
  assert.equal(called, false);
});

test('real keyset query preserves ordered changes across exact page boundaries', async t => {
  let PGlite;
  try { ({ PGlite } = createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err;
    return t.skip('PostgreSQL fixture unavailable');
  }
  const db = new PGlite();
  try {
    await db.exec("create table games(id uuid primary key, slug text); insert into games select md5(i::text)::uuid, 'game-' || i from generate_series(1,1000) i");
    const sizes = [];
    const tx = { unsafe: async (q,args) => {
      const rows = (await db.query(q,args)).rows;
      sizes.push(rows[0].changed?.length ?? 0);
      return rows;
    }};
    const initial = await inventoryFor(tx);
    const prior = { rows: initial.map(item => ({ item })) };
    assert.deepEqual(await inventoryFor(tx, prior), initial);
    assert.deepEqual(sizes, [500,500,0,0,0,0]);
    await db.exec("delete from games where slug='game-1'; update games set slug='renamed' where slug='game-2'; insert into games values (md5('new')::uuid,'new')");
    const changed = await inventoryFor(tx, prior);
    assert.deepEqual(changed, (await db.query('select id,slug from games order by id')).rows);
  } finally { await db.close(); }
});
