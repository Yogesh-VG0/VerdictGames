import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hostedPlayerObservationSchema } from './hosted-player-observations.mjs';
import { certifiedPlayerVisibilityFence, mirrorPlayerObservations, recoverDeferredPlayerObservations,
  retireMismatchedPlayerOverlays } from './mirror-player-observations.mjs';
import { publicationSignature } from './hosted-publication.mjs';
import { pruneAcknowledgedPlayerReceipts, verifyPlayerArchiveProof } from './player-mirror-retention.mjs';

const id = '10000000-0000-4000-8000-000000000000';
const clock = () => Date.parse('2026-12-09T10:00:00.000Z');

test('retires an exact misattributed latest overlay without touching the base game or checkpoint', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT UNIQUE)');
  for (const statement of hostedPlayerObservationSchema) db.exec(statement);
  const base = '10000000-0000-4000-8000-000000000002';
  db.prepare('INSERT INTO game VALUES (?,?),(?,?)').run(id, 'destiny-2-shadowkeep', base, 'destiny-2');
  const add = db.prepare('INSERT INTO hosted_player_latest VALUES (?,?,?,?,?)');
  add.run(id, 1085660, id, '2026-12-09T09:50:00.000Z', 12887);
  add.run(base, 1085660, base, '2026-12-09T09:51:00.000Z', 9500);
  db.prepare('INSERT INTO hosted_player_slot VALUES (?,?,?,?,?)')
    .run('postgres-player-v2:0000000000000000002', clock(), 'a'.repeat(64), 'b'.repeat(64), 2);
  const catalogue = { prepare: sql => ({ bind: (...params) => ({ all: async () => {
    const results = db.prepare(sql).all(...params);
    return { results, meta: { rows_written: sql.startsWith('DELETE') ? results.length : 0 } };
  } }) }) };
  const options = { catalogue, clock, readVisibility: async () => ({ generation: 'a'.repeat(64), epoch: 1, pending: 0, denied: [] }),
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: clock()+5000 }) };
  assert.deepEqual(await retireMismatchedPlayerOverlays({ ...options, hold: async () => null }),
    { outcome: 'player-overlay-cleanup-deferred', candidates: 1 });
  assert.deepEqual(await retireMismatchedPlayerOverlays(options),
    { outcome: 'player-overlay-cleanup-verified', candidates: 1, rowsWritten: 1 });
  assert.deepEqual(db.prepare('SELECT game_id FROM hosted_player_latest').all().map(row => row.game_id), [base]);
  assert.equal(db.prepare('SELECT observations FROM hosted_player_slot').get().observations, 2);
  assert.equal(await retireMismatchedPlayerOverlays(options), null);
  add.run(id, 1085660, id, '2026-12-09T09:50:00.000Z', 12887);
  const raced = await retireMismatchedPlayerOverlays({ ...options, async hold(request) {
    db.prepare('UPDATE hosted_player_latest SET provider_app_id=?,player_count=? WHERE game_id=?').run(1090200, 7, id);
    return options.hold(request);
  } });
  assert.equal(raced.rowsWritten, 0);
  assert.equal(db.prepare('SELECT provider_app_id FROM hosted_player_latest WHERE game_id=?').get(id).provider_app_id, 1090200);
});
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
    prepare: sql => ({ bind: (...params) => ({ sql, params, first: async () => db.prepare(sql).get(...params) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...params) }) }) }),
    async batch(statements) {
      db.exec('BEGIN');
      let results;
      try {
        results = statements.map(({ sql, params }) => {
          const query = db.prepare(sql);
          if (query.columns().length > 0) {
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
  return { db, state, catalogue, run, latest: () => db.prepare('SELECT * FROM hosted_player_latest').get() };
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

test('replays a retained v1 receipt against a PostgreSQL UTC timestamp and preserves its checkpoint', async t => {
  const { db, run, latest } = fixture(t);
  db.prepare('UPDATE game SET detail=?').run(JSON.stringify({
    steam_app_id: 50, players_updated_at: '2026-11-17 08:02:30.566+00',
  }));
  db.prepare('INSERT INTO hosted_player_slot VALUES (?,?,?,?,?)')
    .run('postgres-player-v1:0000000000000000001', clock(), 'a'.repeat(64), 'b'.repeat(64), 1);
  const result = await run();
  assert.equal(result.checkpoint, '1');
  assert.equal(result.eligibleObservations, 1);
  assert.equal(result.eligibleGames, 1);
  assert.equal(result.publicMatches, 1);
  assert.equal(latest().player_count, 0);
  assert.deepEqual(db.prepare('SELECT slot FROM hosted_player_slot ORDER BY slot').all().map(row => row.slot), [
    'postgres-player-v1:0000000000000000001', 'postgres-player-v2:0000000000000000001',
  ]);
  assert.equal((await run()).outcome, 'player-mirror-current');
});

test('rejects an unreadable matched base timestamp and preserves newer PostgreSQL timestamps', async t => {
  const { db, run, latest } = fixture(t);
  const changeBase = at => db.prepare('UPDATE game SET detail=?')
    .run(JSON.stringify({ steam_app_id: 50, players_updated_at: at }));
  changeBase('unreadable');
  await assert.rejects(run(), /did not persist exactly/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM hosted_player_slot').get().n, 0);
  assert.equal(latest(), undefined);
  changeBase('2026-12-09 09:10:00+00');
  const result = await run();
  assert.equal(result.mappingCandidates, 1);
  assert.equal(result.eligibleObservations, 0);
  assert.equal(result.publicMatches, 0);
  assert.equal(latest(), undefined);
});

test('distinguishes two eligible observations from one latest overlay', async t => {
  const { state, run, latest } = fixture(t);
  state.rows.push({ ...observation, revision: '2', observed_at: '2026-12-09T09:01:00.000Z', players: 11 });
  const result = await run();
  assert.equal(result.inspected, 2);
  assert.equal(result.eligibleObservations, 2);
  assert.equal(result.eligibleGames, 1);
  assert.equal(result.publicMatches, 2);
  assert.equal(latest().player_count, 11);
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

test('accounts for skipped receipts while distinguishing a conflicting base count from a zero', async t => {
  const { db, state, run } = fixture(t);
  db.exec(readFileSync(new URL('./install-player-mirror-dispositions.sql', import.meta.url), 'utf8'));
  const idFor = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const add = db.prepare('INSERT INTO game VALUES (?,?,?)');
  const baseRow = (game, count) => add.run(idFor(game), `game-${game}`, JSON.stringify({
    steam_app_id: 50, players_updated_at: observation.observed_at, current_players: count,
  }));
  baseRow(2, 0);
  baseRow(3, 7);
  baseRow(8, null);
  state.deny = [idFor(4)];
  state.rows = [
    observation,
    ...[2, 3, 4, 5, 6].map(n => ({ ...observation, revision: String(n), game_id: idFor(n),
      slug: `game-${n}`, current_mapping: n !== 5 })),
    { ...observation, revision: '7', game_id: idFor(7), slug: 'destiny-2-shadowkeep', app_id: 1085660 },
    { ...observation, revision: '8', game_id: idFor(8), slug: 'game-8' },
  ];
  state.loseResponse = true;
  const result = await run({ recordDispositions: true });
  assert.equal(result.inspected, 8);
  assert.equal(result.publicMatches, 1);
  assert.match(result.receiptDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.dispositions, {
    sourceMappingChanged: 1, visibilityDenied: 1, wrongSteamListing: 1, missingD1Identity: 1,
    baseCovered: 1, baseUnresolved: 2, newerOverlay: 0, overlayMatch: 1,
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hosted_player_latest').get().n, 1);
  const evidence = db.prepare('SELECT observation_sha256,revisions FROM hosted_player_mirror_disposition').get();
  assert.equal(evidence.observation_sha256, result.receiptDigest);
  const revisions = JSON.parse(evidence.revisions);
  assert.deepEqual(revisions.map(([key, disposition]) => [key, disposition]), [
    ['1', 'overlayMatch'], ['2', 'baseCovered'], ['3', 'baseUnresolved'], ['4', 'visibilityDenied'],
    ['5', 'sourceMappingChanged'], ['6', 'missingD1Identity'], ['7', 'wrongSteamListing'], ['8', 'baseUnresolved'],
  ]);
  assert.deepEqual(revisions.map(([, , payload]) => payload?.[5] ?? null), [0, 0, null, null, null, null, null, null]);
  assert.equal((await run({ recordDispositions: true })).outcome, 'player-mirror-current');
});

test('the durable evidence is metered and commits atomically with the source checkpoint', async t => {
  const { db, run } = fixture(t);
  await assert.rejects(run({ recordDispositions: true }), /did not persist exactly/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM hosted_player_slot').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM hosted_player_latest').get().n, 0);
  db.exec(readFileSync(new URL('./install-player-mirror-dispositions.sql', import.meta.url), 'utf8'));
  assert.equal((await run({ recordDispositions: true })).rowsWritten, 3);
});

test('recovers the exact skipped zero after identity admission without rewinding or overwriting its durable receipt', async t => {
  const { db, state, catalogue, run, latest } = fixture(t);
  for (const path of ['./install-player-mirror-dispositions.sql', './install-player-mirror-recovery.sql']) {
    db.exec(readFileSync(new URL(path, import.meta.url), 'utf8'));
  }
  db.exec('DELETE FROM game');
  assert.equal((await run({ recordDispositions: true, recordRecovery: true })).rowsWritten, 3);
  const checkpoint = db.prepare('SELECT slot FROM hosted_player_slot').get().slot;
  const original = db.prepare('SELECT revisions FROM hosted_player_mirror_disposition').get().revisions;
  assert.equal(JSON.parse(original)[0][1], 'missingD1Identity');
  assert.equal(latest(), undefined);
  db.prepare('INSERT INTO game VALUES (?,?,?)').run(id, 'sample', JSON.stringify({ steam_app_id: 50 }));
  const tx = (parts) => parts[0].includes('SELECT revision') ? Promise.resolve([observation]) : '';
  tx.unsafe = () => ({ simple: async () => {} });
  const sql = { begin: async (_mode, read) => read(tx) };
  let now = clock();
  const options = { catalogue, sql, clock: () => now,
    readVisibility: async () => ({ generation: 'a'.repeat(64), epoch: 1, pending: 0, denied: state.deny }),
    hold: async ({ batchSha256, writes }) => ({ rows: writes, batchSha256, deadline: now + 5000 }) };
  db.exec("UPDATE hosted_player_mirror_retry SET reason='baseUnresolved'");
  await assert.rejects(recoverDeferredPlayerObservations(options), /Invalid player recovery queue/);
  assert.equal(latest(), undefined);
  db.exec("UPDATE hosted_player_mirror_retry SET reason='missingD1Identity'");
  state.deny = [id];
  assert.deepEqual(await recoverDeferredPlayerObservations(options),
    { outcome: 'player-mirror-recovery-reconciled', attempted: 1, resolved: 0, rowsWritten: 1 });
  assert.equal(latest(), undefined);
  assert.equal(await recoverDeferredPlayerObservations(options), null);
  now += 4 * 3_600_000;
  state.deny = [];
  state.loseResponse = true;
  assert.deepEqual(await recoverDeferredPlayerObservations(options),
    { outcome: 'player-mirror-recovery-reconciled', attempted: 1, resolved: 1, rowsWritten: null });
  assert.equal(latest().player_count, 0);
  assert.equal(db.prepare('SELECT slot FROM hosted_player_slot').get().slot, checkpoint);
  assert.equal(db.prepare('SELECT revisions FROM hosted_player_mirror_disposition').get().revisions, original);
  assert.equal(await recoverDeferredPlayerObservations(options), null);
});

test('player source pruning waits seven days and retains all deferred revisions', async t => {
  const { db, state, catalogue, run } = fixture(t);
  for (const path of ['./install-player-mirror-dispositions.sql', './install-player-mirror-retention-d1.sql']) {
    db.exec(readFileSync(new URL(path, import.meta.url), 'utf8'));
  }
  const absent = '10000000-0000-4000-8000-000000000002';
  state.rows.push({ ...observation, revision: '2', game_id: absent, slug: 'pending' });
  const delivery = await run({ recordDispositions: true });
  const slot = db.prepare('SELECT slot FROM hosted_player_slot').get().slot;
  const config = { catalogueDatabaseId: 'the-catalogue', sourceProjectRef: 'the-source' };
  const key = Buffer.alloc(32, 7);
  const archiveSha256 = 'a'.repeat(64);
  const recoveryPoint = new Date(clock()).toISOString();
  const verified = { kind: 'verdictgames-player-mirror-archive-v1', databaseId: config.catalogueDatabaseId,
    slot, receiptSha256: delivery.receiptDigest, archivedThroughRevision: '2',
    recovery: { kind: 'verdict-recovery-verified-v1', project: config.sourceProjectRef,
      recoveryPoint, restoredAt: recoveryPoint, downloadedAt: recoveryPoint,
      archiveSha256, downloadedSha256: archiveSha256, restoreSha256: 'b'.repeat(64), driveFileId: 'fixtureDriveId' } };
  const body = JSON.stringify(verified);
  const envelope = { body, signature: publicationSignature(body, key) };
  const proof = verifyPlayerArchiveProof(envelope, key, config, clock());
  assert.throws(() => verifyPlayerArchiveProof({ ...envelope, body: body + ' ' }, key, config, clock()), /independently verified/);
  assert.throws(() => verifyPlayerArchiveProof(envelope, key, { ...config, catalogueDatabaseId: 'foreign' }, clock()), /exact restored/);
  const sevenDays = 7 * 86_400_000;
  let now = clock() + sevenDays - 1;
  let calls = 0;
  const options = { catalogue, proof, clock: () => now,
    hold: async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: now + 1000 }),
    prune: async (replays, through, point) => {
      calls++;
      assert.deepEqual(replays.map(row => [row[5], row[6]]), [[0, '1']]);
      assert.equal(through, '2');
      assert.equal(point, recoveryPoint);
      return 1;
    } };
  assert.equal(await pruneAcknowledgedPlayerReceipts(options), null);
  assert.equal(calls, 0);
  now++;
  await assert.rejects(pruneAcknowledgedPlayerReceipts({ ...options, proof: { ...proof, receiptSha256: 'f'.repeat(64) } }),
    /archived checkpoint changed/);
  assert.deepEqual(await pruneAcknowledgedPlayerReceipts(options), {
    outcome: 'player-mirror-retention-acknowledged', checkpoint: slot, eligible: 1, deleted: 1,
  });
  assert.equal(await pruneAcknowledgedPlayerReceipts(options), null);
  assert.equal(calls, 1);
  assert.equal(db.prepare('SELECT observations FROM hosted_player_slot').get().observations, 2);
});
