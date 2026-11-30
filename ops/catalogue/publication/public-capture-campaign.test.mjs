import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assembleCampaignProjection, openCampaignJournal, runCampaignPage, withCampaignLock } from './public-capture-campaign.mjs';
import { assertReadResourceBudget } from './source-read-admission.mjs';
import { assertCatalogueMaintenanceTriggers } from '../../../scripts/lib/guarded-catalogue-write.mjs';

const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const approval = { operation: 'paced-public-catalogue-v1', binding: { projectRef: 'a'.repeat(20), authority: a },
  start: '10', from: '2026-11-30T00:00:00Z', until: '2026-12-04T00:00:00Z', dailyLimit: 6, rollbackReceiptSha256: 'f'.repeat(64) };

function fixture(overrides = {}) {
  const path = join(mkdtempSync(join(tmpdir(), 'verdict-campaign-test-')), 'journal.enc');
  const journal = openCampaignJournal(path, Buffer.alloc(32, 1), 'a'.repeat(64));
  let time = Date.parse('2026-11-30T00:30:00Z');
  const run = runRead => runCampaignPage({ approval: { ...approval, ...overrides }, journal,
    runRead, now: () => time, windowEndsAt: time + 1_200_000 });
  return { path, journal, run, tick: (minutes = 10) => { time += minutes * 60_000; } };
}

const game = (id, slug) => ({ id, slug });
const page = (phase, start, ids, games, extra = {}) => ({ phase, start, ids, games,
  cursor: ids.at(-1) ?? null, complete: true, players: [], mobile: [], ...extra });

test('resumes the encrypted scan, repairs a deletion, and seals only after the final fence closes', async () => {
  const f = fixture();
  await f.run(async cursor => {
    assert.equal(cursor.phase, 'scan');
    return { page: page('scan', '10', [a, b], [game(a, 'stale-to-delete'), game(b, 'keep')]) };
  });
  assert.throws(() => assembleCampaignProjection(f.journal.load()), /incomplete/);
  assert.ok(!readFileSync(f.path).includes(Buffer.from('stale-to-delete')));
  f.tick();
  await f.run(async cursor => {
    assert.equal(cursor.start, '10');
    return { page: page('repair', '10', [a], [], { before: '15', sourceHead: null }) };
  });
  f.tick();
  const result = await f.run(async cursor => {
    assert.equal(cursor.start, '15');
    return { page: page('repair', '15', [b], [game(b, 'new-title')], { before: '17', sourceHead: '8' }) };
  });
  assert.equal(result.outcome, 'awaiting-certification');
  const sealed = assembleCampaignProjection(f.journal.load());
  assert.deepEqual(sealed.projection.games, [game(b, 'new-title')]);
  assert.equal(sealed.projection.before, '17');
  assert.equal(sealed.publishable, false);
});

test('debits interrupted admissions, backs off, and records the exact failed resource', async () => {
  const f = fixture({ dailyLimit: 1 });
  const result = await f.run(async () => assertReadResourceBudget({ swapIn: 201 }));
  assert.deepEqual(result.failure, { reason: 'Read admission rejected swapIn: 201 (ceiling 200)', counter: 'swapIn', measured: 201, limit: 200 });
  assert.equal(f.journal.load().cursor, null);
  assert.equal((await f.run(async () => assert.fail('No second admission'))).outcome, 'daily-limit');
  f.tick(24 * 60);
  await f.run(async () => ({ page: page('scan', '10', [a], [game(a, 'first')]) }));
  assert.equal(f.journal.load().used, 1);
});

test('rejects wrong approval or key, corrupted ciphertext, and concurrent ownership', async () => {
  const f = fixture();
  await f.run(async () => ({ page: page('scan', '10', [a], [game(a, 'first')]) }));
  assert.throws(() => openCampaignJournal(f.path, Buffer.alloc(32, 2), 'a'.repeat(64)).load());
  assert.throws(() => openCampaignJournal(f.path, Buffer.alloc(32, 1), 'b'.repeat(64)).load());
  await withCampaignLock(f.path, async () => {
    await assert.rejects(withCampaignLock(f.path, async () => assert.fail('Concurrent owner')), { code: 'EEXIST' });
  });
  const corrupted = readFileSync(f.path);
  corrupted[corrupted.length - 1] ^= 1;
  writeFileSync(f.path, corrupted);
  assert.throws(() => f.journal.load());
});

test('a changed authority halts the campaign without advancing its checkpoint', async () => {
  const f = fixture();
  await assert.rejects(f.run(async () => { throw new Error('Campaign source authority or cutoff changed'); }), /authority/);
  f.tick();
  assert.equal((await f.run(async () => assert.fail('No source connection'))).outcome, 'halted');
  assert.equal(f.journal.load().start, '10');
});

test('incumbent maintenance accepts disabled staged triggers after rollback while original triggers stay required', () => {
  const flag = process.env.CATALOGUE_SOURCE_MUTATION_GUARD;
  const rows = [{ tgname: 'original', tgenabled: 'O' }, { tgname: 'guarded_game_update', tgenabled: 'D' },
    { tgname: 'dirty_projected_games_update', tgenabled: 'D' }];
  try {
    delete process.env.CATALOGUE_SOURCE_MUTATION_GUARD;
    assert.doesNotThrow(() => assertCatalogueMaintenanceTriggers(rows, ['original']));
    assert.throws(() => assertCatalogueMaintenanceTriggers(rows.slice(1), ['original']), /unexpected or missing/);
    process.env.CATALOGUE_SOURCE_MUTATION_GUARD = '1';
    assert.throws(() => assertCatalogueMaintenanceTriggers(rows, ['original']), /unexpected or missing/);
  } finally {
    if (flag === undefined) delete process.env.CATALOGUE_SOURCE_MUTATION_GUARD;
    else process.env.CATALOGUE_SOURCE_MUTATION_GUARD = flag;
  }
});

test('pilot checkpoints two full pages per size and stops after six shared-budget attempts', async () => {
  const f = fixture({ accelerationPilot: 'paired-25-50-100-v1', dailyLimit: 4 });
  let nextId = 0;
  const observed = [];
  const read = async ({ limit, cursor }) => {
    observed.push(limit);
    if (nextId > 0) assert.equal(cursor, a.slice(0, -4) + String(nextId).padStart(4, '0'));
    const ids = Array.from({ length: limit }, () => a.slice(0, -4) + String(++nextId).padStart(4, '0'));
    return { page: page('scan', '10', ids, [], { complete: false }),
      measurement: { transactionRoundTripMs: 100 }, telemetry: { first: { faults: 5 } } };
  };
  for (let i = 0; i < 4; i++) {
    assert.equal((await f.run(read)).outcome, 'checkpointed');
    f.tick();
  }
  assert.equal((await f.run(read)).outcome, 'daily-limit');
  f.tick(24 * 60);
  for (let i = 0; i < 2; i++) {
    assert.equal((await f.run(read)).outcome, 'checkpointed');
    f.tick();
  }
  const done = await f.run(async () => assert.fail('A seventh attempt must never start'));
  assert.equal(done.outcome, 'pilot-complete');
  assert.deepEqual(observed, [25, 25, 50, 50, 100, 100]);
  assert.equal(done.pilotReceipts.length, 6);
  assert.equal(f.journal.load().used, 2);
  assert.ok(done.pilotReceipts.every(row => row.responseBytes > 0 && row.transactionRoundTripMs === 100));
});

test('pilot debits a failed attempt and cannot advance after an interrupted checkpoint', async () => {
  const f = fixture({ accelerationPilot: 'paired-25-50-100-v1' });
  const failed = await f.run(async () => {
    throw Object.assign(new Error('Lock wait exceeded'), { code: '55P03' });
  });
  assert.equal(failed.outcome, 'pilot-stopped');
  assert.equal(failed.failure.sqlState, '55P03');
  assert.equal(f.journal.load().used, 1);
  assert.equal(f.journal.load().notBefore, failed.resumeAt);
  f.tick();
  assert.equal((await f.run(async () => assert.fail('No automatic retry'))).outcome, 'pilot-stopped');

  const g = fixture({ accelerationPilot: 'paired-25-50-100-v1' });
  await g.run(async ({ limit }) => {
    assert.equal(limit, 25);
    return { page: null, measurement: { transactionRoundTripMs: 300 } };
  });
  assert.equal(g.journal.load().pilotAttempts, 1);
  assert.equal(g.journal.load().pilotReceipts, undefined);
  g.tick();
  assert.equal((await g.run(async () => assert.fail('Incomplete attempt'))).outcome, 'pilot-stopped');
});
