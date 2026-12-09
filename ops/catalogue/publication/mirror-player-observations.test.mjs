import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hostedPlayerObservationSchema } from './hosted-player-observations.mjs';
import { certifiedPlayerVisibilityFence, mirrorPlayerObservations } from './mirror-player-observations.mjs';

const id = '10000000-0000-4000-8000-000000000000';
const clock = () => Date.parse('2026-12-09T10:00:00.000Z');
const observation = { revision: '1', game_id: id, slug: 'sample', app_id: 50,
  observed_at: '2026-12-09T09:00:00.000Z', captured_at: '2026-12-09T09:02:00.000Z', players: 0, current_mapping: true };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT NOT NULL,detail TEXT NOT NULL)');
  for (const sql of hostedPlayerObservationSchema) db.exec(sql);
  db.prepare('INSERT INTO game VALUES (?,?,?)').run(id, 'sample', JSON.stringify({ steam_app_id: 50 }));
  const state = { rows: [observation], deny: [], loseResponse: false, denyBudget: false };
  const catalogue = {
    prepare: sql => ({ bind: (...params) => ({ sql, params, first: async () => db.prepare(sql).get(...params) ?? null }) }),
    async batch(statements) {
      db.exec('BEGIN');
      let results;
      try {
        results = statements.map(({ sql, params }) => {
          const query = db.prepare(sql);
          if (sql.startsWith('SELECT')) {
            query.get(...params);
            return { meta: { rows_written: 0 } };
          }
          return { meta: { rows_written: query.run(...params).changes } };
        });
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (state.loseResponse) throw Error('simulated lost acknowledgement');
      return results;
    },
  };
  const run = (override = {}) => mirrorPlayerObservations({ catalogue, clock,
    readSource: async after => state.rows.filter(row => BigInt(row.revision) > BigInt(after)),
    readVisibility: async () => certifiedPlayerVisibilityFence(
      { generation: 'a'.repeat(64), manifestSha256: 'a'.repeat(64), epoch: 1, pending: 0 },
      { epoch: 1, pending: 0, denied: state.deny }),
    hold: async ({ batchSha256, writes }) => state.denyBudget ? null : { rows: writes, batchSha256, deadline: clock()+5000 },
    ...override,
  });
  return { db, state, run, latest: () => db.prepare('SELECT * FROM hosted_player_latest').get() };
}

test('rejects an unsettled or mismatched certificate or visibility ledger before the source read', async t => {
  const { run, latest } = fixture(t);
  const generation = 'a'.repeat(64);
  const certificate = { generation, manifestSha256: generation, epoch: 1, pending: 0 };
  const state = { epoch: 1, pending: 0, denied: [] };
  for (const [cert, ledger] of [
    [{ ...certificate, pending: 1 }, state],
    [certificate, { ...state, pending: 1 }],
    [certificate, { ...state, epoch: 2 }],
    [{ ...certificate, manifestSha256: 'b'.repeat(64) }, state],
  ]) {
    await assert.rejects(run({
      readVisibility: async () => certifiedPlayerVisibilityFence(cert, ledger),
      readSource: async () => assert.fail('Unexpected PostgreSQL read'),
    }), /Catalogue visibility certificate did not verify/);
  }
  assert.equal(latest(), undefined);
});

test('mirrors a committed zero with durable recovery, then picks up later receipts without duplicates', async t => {
  const { db, state, run, latest } = fixture(t);
  state.loseResponse = true;
  const first = await run();
  assert.equal(first.outcome, 'player-mirror-reconciled');
  assert.equal(first.rowsWritten, null);
  assert.equal(latest().player_count, 0);
  assert.equal((await run()).outcome, 'player-mirror-current');
  state.loseResponse = false;
  state.rows = [{ ...observation, revision: '2', observed_at: '2026-12-09T09:01:00.000Z', players: 13 }];
  assert.equal((await run()).checkpoint, '2');
  assert.equal(latest().player_count, 13);
  assert.equal(db.prepare('SELECT count(*) AS n FROM hosted_player_slot').get().n, 2);
});

test('advances past denied and remapped receipts but holds position when the write budget is unavailable', async t => {
  const { db, state, run, latest } = fixture(t);
  state.denyBudget = true;
  assert.equal((await run()).outcome, 'player-mirror-awaits-write-budget');
  assert.equal(db.prepare('SELECT count(*) AS n FROM hosted_player_slot').get().n, 0);
  state.denyBudget = false;
  state.deny = [id];
  assert.equal((await run()).mappingCandidates, 0);
  assert.equal(latest(), undefined);
  state.deny = [];
  state.rows = [{ ...observation, revision: '2', current_mapping: false }, { ...observation, revision: '3', app_id: 51 }];
  assert.equal((await run()).checkpoint, '3');
  assert.equal(latest(), undefined);
});

test('an admitted new AppID replaces only the obsolete identity after a remap', async t => {
  const { state, run, latest, db } = fixture(t);
  db.prepare('INSERT INTO hosted_player_latest VALUES (?,?,?,?,?)').run(id, 40, id, '2026-12-09T09:30:00.000Z', 90);
  assert.equal((await run()).publicMatches, 1);
  assert.equal(latest().provider_app_id, 50);
  assert.equal(latest().player_count, 0);
});

test('older or conflicting observations cannot replace a newer or exact-time measurement', async t => {
  const { state, run, latest, db } = fixture(t);
  db.prepare('INSERT INTO hosted_player_latest VALUES (?,?,?,?,?)').run(id, 50, id, observation.observed_at, 90);
  await assert.rejects(run(), /did not persist exactly/);
  state.rows = [{ ...observation, observed_at: '2026-12-09T08:00:00.000Z' }];
  assert.equal((await run()).publicMatches, 1);
  assert.equal(latest().player_count, 90);
});

test('rejects a moved visibility fence before touching the projection', async t => {
  const { run, latest } = fixture(t);
  let reads = 0;
  await assert.rejects(run({ readVisibility: async () => ({ generation: 'a'.repeat(64), epoch: reads++, pending: 0, denied: [] }) }),
    /visibility changed before write/);
  assert.equal(latest(), undefined);
});
