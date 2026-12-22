import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createPublicationD1 } from './hosted-publication-adapters.mjs';
import { publicationWriteBudgetSchema } from './publication-write-budget.mjs';
import { accountReadStop, adminReadDailyCap, D1ReadBudgetError, openAdministrativeReadBudget } from './administrative-read-budget.mjs';

const start = Date.parse('2026-12-12T00:10:00Z');

function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(publicationWriteBudgetSchema);
  const db = { prepare: statement => ({ bind: (...values) => ({
    all: () => sql.prepare(statement).run(...values),
    first: () => sql.prepare(statement).get(...values),
  }) }) };
  let now = start;
  const usage = () => ({ scope: 'account', plan: 'free', utcDay: new Date(now).toISOString().slice(0, 10),
    observedAt: new Date(now).toISOString(), rowsRead: 150_000 });
  const open = (limit, sample = usage, minimum = limit) => openAdministrativeReadBudget({ control: db, readUsage: async () => sample(), limit, minimum,
    clock: () => now });
  return { sql, usage, open, advance: ms => { now += ms; } };
}

test('daily reservations serialize across jobs, retain actual reads and stay out of the write ledger', async t => {
  const { sql, open } = fixture(t);
  const first = await open(adminReadDailyCap - 200);
  await assert.rejects(open(100), D1ReadBudgetError);
  const meter = first.book(80);
  meter(17);
  await first.close();
  const saved = sql.prepare('SELECT utc_day,held_rows FROM publication_write_hold').get();
  assert.equal(saved.utc_day, 'reads:2026-12-12');
  assert.ok(saved.held_rows > 17 && saved.held_rows < 500);
  assert.ok(await open(100));
  assert.equal(sql.prepare('SELECT count(*) AS n FROM publication_write_hold WHERE utc_day=?').get('2026-12-12').n, 0);
});

test('fresh public headroom is required and an uncertain query keeps the reservation', async t => {
  const { sql, open, usage, advance } = fixture(t);
  await assert.rejects(open(100, () => ({ ...usage(), rowsRead: accountReadStop - 99 })), D1ReadBudgetError);
  await assert.rejects(open(100, () => ({ ...usage(), observedAt: '2026-12-11T23:00:00Z' })), D1ReadBudgetError);
  const first = await open(100);
  const done = first.book(75);
  assert.throws(() => first.book(26), D1ReadBudgetError);
  assert.throws(() => done(76), /reviewed read envelope/);
  assert.throws(() => first.book(1), D1ReadBudgetError);
  await first.close();
  assert.equal(sql.prepare('SELECT held_rows FROM publication_write_hold').get().held_rows, 294);
  advance(86_400_000);
  assert.ok(await open(100));
});

test('settlement retains the same accounting envelope reserved at admission and closes once', async t => {
  const { sql, open } = fixture(t);
  const budget = await open(500);
  assert.equal(sql.prepare('SELECT held_rows FROM publication_write_hold').get().held_rows, 694);
  budget.book(30)(23);
  const first = budget.close();
  assert.equal(budget.close(), first);
  await first;
  assert.equal(sql.prepare('SELECT held_rows FROM publication_write_hold').get().held_rows, 217);
  assert.throws(() => budget.book(1), D1ReadBudgetError);
});

test('the account watermark includes fixed accounting reads before creating the lease', async t => {
  const { sql, open, usage } = fixture(t);
  await assert.rejects(open(100, () => ({ ...usage(), rowsRead: accountReadStop - 294 })), D1ReadBudgetError);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM publication_write_hold').get().n, 0);
});

test('D1 adapter refuses an unreserved request and stops after missing row metadata', async t => {
  const { open } = fixture(t);
  const budget = await open(100);
  let calls = 0;
  const db = createPublicationD1({ accountId: 'a'.repeat(32), databaseId: '11111111-1111-4111-8111-111111111111',
    readToken: 'fixture', readBudget: budget, defaultReadRows: 101, send: async () => {
      calls++;
      return Response.json({ success: true, result: [{ success: true, results: [], meta: { rows_written: 0 } }] });
    } });
  await assert.rejects(db.prepare('SELECT 1').bind().all(), D1ReadBudgetError);
  assert.equal(calls, 0);
  await assert.rejects(db.prepare('SELECT 1', 10).bind().all(), /incomplete metering/);
  await assert.rejects(db.prepare('SELECT 1', 10).bind().all(), D1ReadBudgetError);
  assert.equal(calls, 1);
});

test('an explicitly elastic lease uses only unheld administrative reads and settles actual usage', async t => {
  const { sql, open } = fixture(t);
  const uncertain = await open(1_509_808);
  assert.throws(() => uncertain.book(10)(undefined), /incomplete metering/);
  await uncertain.close();
  assert.equal(sql.prepare('SELECT held_rows FROM publication_write_hold').get().held_rows, 1_510_002);
  await assert.rejects(open(325_000, undefined, 89_805), D1ReadBudgetError);
  const stage = await open(325_000, undefined, 65_000);
  assert.equal(stage.allowance, 89_804);
  assert.throws(() => stage.book(89_805), D1ReadBudgetError);
  stage.book(2_000)(450);
  assert.deepEqual(stage.usage(), { allowance: 89_804, reads: 450, accountingReads: 194, uncertain: false });
  await stage.close();
  assert.deepEqual(sql.prepare('SELECT held_rows FROM publication_write_hold ORDER BY held_rows').all().map(row => row.held_rows),
    [644, 1_510_002]);
});

test('only metered staging reads use the longer timeout and uncertain operations are never replayed', async t => {
  const {open,sql}=fixture(t);
  const original=AbortSignal.timeout;
  const durations=[];
  t.mock.method(AbortSignal,'timeout',ms=>{durations.push(ms);return original.call(AbortSignal,ms);});
  for(const [stagingReads,query,ms] of [[true,'SELECT ordinal FROM fixture',25000],
    [false,'SELECT ordinal FROM fixture',8000],[true,'UPDATE fixture SET a=1',8000]]){
    const budget=await open(100);
    let attempts=0;
    const db=createPublicationD1({accountId:'a'.repeat(32),databaseId:'11111111-1111-4111-8111-111111111111',
      readToken:'test',writeToken:'test',readBudget:budget,stagingReads,
      send:async()=>{attempts++;throw new DOMException('timeout','TimeoutError');}});
    await assert.rejects(db.prepare(query,68).bind().all(),{name:'TimeoutError'});
    assert.equal(attempts,1);
    assert.equal(durations.at(-1),ms);
    assert.equal(budget.usage().uncertain,true);
    await budget.close();
  }
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM publication_write_hold WHERE held_rows>=100').get().n,3);
});

test('only the bounded metered Browse detail page gets more time without retrying', async t=>{
  const sql='SELECT id,slug,detail FROM game WHERE id>? ORDER BY id LIMIT ?';
  const durations=[];
  t.mock.method(AbortSignal,'timeout',ms=>{durations.push(ms);return new AbortController().signal;});
  const db=createPublicationD1({accountId:'a'.repeat(32),databaseId:'11111111-1111-4111-8111-111111111111',
    readToken:'test',readBudget:{book:n=>{assert.ok(n>0);return ()=>assert.fail('uncertain');}},
    send:async()=>{throw new DOMException('timeout','TimeoutError');}});
  for(const [page,rows] of [[128,132],[129,132],[128,133]]) {
    await assert.rejects(db.prepare(sql,rows).bind('',page).all(),{name:'TimeoutError'});
  }
  const page=db.prepare(sql,132).bind('',128);
  await assert.rejects(db.batch([page,page]),{name:'TimeoutError'});
  assert.deepEqual(durations,[25000,8000,8000,8000]);
});
