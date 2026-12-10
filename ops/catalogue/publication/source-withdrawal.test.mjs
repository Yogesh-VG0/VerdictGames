import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createWithdrawalLedger } from '../database/withdrawal-ledger.mjs';
import { createGameMutationAdapter, createGuardedSourceMutations, createPostgresSourceMutationStore } from '../transactions/guarded-source-mutations.mjs';
import { createSourceMutationWorker, restrictSourceMutationControls } from '../transactions/source-mutation-worker.mjs';
import { reviewedSteamReservation } from '../../../scripts/lib/guarded-catalogue-write.mjs';
import { installWithdrawalVisibility, withdrawalVisibilitySha256 } from './install-withdrawal-visibility.mjs';

const id = ordinal => `00000000-0000-4000-8000-${String(ordinal).padStart(12, '0')}`;
const generation = 'a'.repeat(64);

test('metered withdrawal schema preserves the incumbent certificate and existing denies', async () => {
  using sql = new DatabaseSync(':memory:');
  for (const name of ['withdrawal-ledger.sql', 'source-mutation-barrier.sql']) {
    sql.exec(readFileSync(new URL('../database/' + name, import.meta.url), 'utf8'));
  }
  sql.prepare('UPDATE visibility_epoch SET active_generation=? WHERE slot=1').run(generation);
  sql.prepare("INSERT INTO visibility_command VALUES (?,?,?,'hidden','withdraw',1,2)").run(id(1), id(2), id(3));
  const db = {
    prepare(query) {
      return { bind(...params) {
        return { first: async () => sql.prepare(query).get(...params), all: async () => ({ results: sql.prepare(query).all(...params) }),
          execute: () => ({ success: true, meta: { rows_written: sql.prepare(query).run(...params).changes } }) };
      } };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const result = statements.map(statement => statement.execute());
        sql.exec('COMMIT');
        return result;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const approval = { epoch: 1, generation, schemaSha256: withdrawalVisibilitySha256 };
  await assert.rejects(installWithdrawalVisibility(db, { ...approval, epoch: 0 }, async () => null), /certificate and epoch/);
  await assert.rejects(installWithdrawalVisibility(db, approval, async () => null), /metered allowance/);
  const permit = async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: Infinity });
  assert.deepEqual(await installWithdrawalVisibility(db, approval, permit),
    { outcome: 'withdrawal-visibility-installed', epoch: 1, denied: 1 });
  assert.deepEqual(await installWithdrawalVisibility(db, approval, async () => assert.fail('Already installed')),
    { outcome: 'withdrawal-visibility-already-installed', epoch: 1, denied: 1 });
});

test('frozen source rejects other reservations and still permits settlement', async () => {
  let reserved = 0;
  const games = { mutate: async (_command, _actor, _existing, scoped) => {
    assert.equal(scoped, true);
    reserved++;
  } };
  const coordinator = { reserveAutomation: () => assert.fail('Automation must not reserve'),
    settleAutomation: async () => 'prior receipt',
    verifyWithdrawalReadiness: async () => ({ epoch: 0, generation }) };
  let ready = false;
  let matches = false;
  const guard = restrictSourceMutationControls(games, coordinator, {
    hasScopedPublicationUpdateFreeze: async () => true,
    hasScopedWithdrawalControls: async () => ready,
    verifyScopedWithdrawalTargets: async () => matches,
  });
  await assert.rejects(guard.games.mutate({ action: 'delete', rows: [{}] }), /only scoped withdrawals/);
  await assert.rejects(guard.automation.reserveAutomation(), /blocks automation reservations/);
  assert.equal(await guard.automation.settleAutomation(), 'prior receipt');
  const command = { action: 'update', rows: [{ isAdult: true }] };
  await assert.rejects(guard.games.mutate(command), /controls are inactive/);
  assert.equal(reserved, 0);
  ready = true;
  await assert.rejects(guard.games.mutate(command), /identities did not verify/);
  assert.equal(reserved, 0);
  matches = true;
  await guard.games.mutate(command);
  assert.equal(reserved, 1);
  assert.deepEqual(await guard.verifyWithdrawalReadiness(), { epoch: 0, generation });
});

test('withdrawal treats a missing source freeze readback as frozen', async () => {
  for (const [rows, frozen] of [[[{ active: true }], true], [[{ active: false }], false], [[], true]]) {
    const store = createPostgresSourceMutationStore(async () => rows);
    assert.equal(await store.hasScopedPublicationUpdateFreeze(), frozen);
  }
});

test('frozen source admits only the exact reviewed Steam command and an intact scoped executor', async () => {
  let now = Date.parse('2026-12-11T01:00:00.000Z');
  let ready = true;
  const games = [id(1), id(2)];
  const approval = reviewedSteamReservation(id(5), games, '1'.repeat(64), '2'.repeat(64),
    '2026-12-11T01:00:00.000Z', '2026-12-11T02:00:00.000Z');
  const command = { id: approval.id, payloadSha256: approval.payloadSha256, targets: { games } };
  const coordinator = { reserveAutomation: async value => value };
  const { automation } = restrictSourceMutationControls({}, coordinator, {
    hasScopedPublicationUpdateFreeze: async () => true,
    hasScopedSteamScoreControls: async () => ready,
  }, approval, () => now);
  assert.equal(await automation.reserveAutomation(command), command);
  await assert.rejects(automation.reserveAutomation({ ...command, id: id(7) }), /blocks automation/);
  await assert.rejects(automation.reserveAutomation({ ...command, payloadSha256: '3'.repeat(64) }), /blocks automation/);
  await assert.rejects(automation.reserveAutomation({ ...command, targets: { games: [id(1)] } }), /blocks automation/);
  ready = false;
  await assert.rejects(automation.reserveAutomation(command), /blocks automation/);
  ready = true;
  now = Date.parse(approval.from) - 1;
  await assert.rejects(automation.reserveAutomation(command), /blocks automation/);
  now = Date.parse(approval.expiresAt);
  await assert.rejects(automation.reserveAutomation(command), /blocks automation/);
});

for (const scoped of [false, true]) test(`${scoped ? 'scoped' : 'ordinary'} withdrawal persists a deny after a lost commit response`, async () => {
  using sql = new DatabaseSync(':memory:');
  const install = file => sql.exec(readFileSync(new URL(`../database/${file}`, import.meta.url), 'utf8'));
  install('withdrawal-ledger.sql');
  install('source-mutation-barrier.sql');
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      return { bind(...params) {
        return { first: () => statement.get(...params), execute: () => statement.columns().length ?
          { results: statement.all(...params) } : { meta: statement.run(...params) } };
      } };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        sql.exec('COMMIT');
        return results;
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    },
  };
  const game = { id: id(1), slug: 'fixture', title: 'Fixture', isAdult: false };
  let receipt;
  let claims = 0;
  const source = {
    find: async () => receipt,
    async claim(intent, outcome, write) {
      claims++;
      const result = await write(async (parts, ...values) => {
        if (scoped) {
          assert.match(parts.join('?'), /^SELECT \* FROM catalogue_mutation\.apply_scoped_withdrawal/);
          assert.deepEqual(values, [intent.id, game.id, game.slug]);
          game.isAdult = true;
        } else {
          assert.match(parts.join('?'), /^UPDATE public\.games/);
          assert.equal(values[2], game.id);
          assert.equal(values[3], game.slug);
          game.isAdult = values[1];
        }
        return [{ id: game.id, slug: game.slug, title: game.title, is_adult: game.isAdult }];
      });
      receipt = { id: intent.id, digest: intent.digest, outcome, result, targets: intent.targets, sourceXid: '42', deletedGames: [] };
      throw new Error('Source response lost after commit');
    },
  };
  const coordinator = createGuardedSourceMutations({ db, source, authorize: context => context.actorId });
  const operator = createGameMutationAdapter(coordinator);
  const mutation = { id: id(2), action: 'update', rows: [{ gameId: game.id, expectedSlug: game.slug, isAdult: true }] };
  const actor = { actorId: id(3) };
  const ledger = createWithdrawalLedger(db);
  await ledger.activate(generation, generation, 0);
  const mutate = command => operator.mutate(command, actor, false, scoped);
  if (scoped) {
    await assert.rejects(mutate({ ...mutation, rows: [{ ...mutation.rows[0], slug: 'changed' }] }), /only accepts exact/);
  }
  await assert.rejects(mutate(mutation), /withdrawal ledger is unavailable/);
  assert.equal(claims, 0);
  assert.equal((await ledger.publicationState()).epoch, 0);

  install('source-mutation-visibility.sql');
  assert.deepEqual(await coordinator.verifyWithdrawalReadiness(), { epoch: 0, generation });
  await assert.rejects(mutate(mutation), /response lost/);
  assert.equal(game.isAdult, true);
  assert.equal((await ledger.publicationState()).epoch, 1);
  await assert.rejects(mutate({ ...mutation, id: id(4) }), /UNIQUE constraint failed/);
  assert.equal(claims, 1);
  assert.equal((await ledger.publicationState()).epoch, 1);
  await assert.rejects(coordinator.verifyWithdrawalReadiness(), /No settled active visibility certificate/);
  await assert.rejects(ledger.activate('b'.repeat(64), 'b'.repeat(64), 1), /Unresolved source mutation/);
  await coordinator.reconcile(mutation.id);
  assert.deepEqual(await ledger.publicationState(), { epoch: 2, pending: 0, denied: [game.id] });
  assert.equal(await ledger.readDeletedGame(game.id), undefined);
  await ledger.activate('b'.repeat(64), 'b'.repeat(64), 2, generation);
  assert.deepEqual(await ledger.publicationState(), { epoch: 2, pending: 0, denied: [game.id] });
  await assert.rejects(ledger.activate(generation, generation, 0), /epoch changed/);
  await mutate(mutation);
  assert.equal(claims, 1);
  assert.equal((await ledger.publicationState()).epoch, 2);
});

test('readiness requires the existing service proof and a verified administrator', async () => {
  const env = { SOURCE_MUTATION_ORIGIN: 'https://operator.invalid', SOURCE_MUTATION_PROOF: 'a'.repeat(64) };
  const actorId = id(1);
  const worker = createSourceMutationWorker({
    verifyAdmin: async actor => actor === actorId ? actor : null,
    verifyWithdrawalReadiness: async () => ({ epoch: 4, generation }),
    games: { mutate: () => assert.fail('Readiness must never mutate') },
  });
  const request = (actor, proof = env.SOURCE_MUTATION_PROOF) => worker.fetch(new Request(
    env.SOURCE_MUTATION_ORIGIN + '/internal/source/withdrawal-readiness', {
      method: 'POST', body: JSON.stringify({ actorId: actor }),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + proof },
    }), env);
  assert.equal((await request(actorId, 'b'.repeat(64))).status, 404);
  assert.equal((await request(id(2))).status, 403);
  assert.deepEqual(await (await request(actorId)).json(), { success: true, epoch: 4, generation });
});
