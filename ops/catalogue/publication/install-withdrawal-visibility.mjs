import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { migrationDigest } from './reconcile-current-data.mjs';

const source = readFileSync(new URL('../database/source-mutation-visibility.sql', import.meta.url), 'utf8');
export const withdrawalVisibilitySha256 = createHash('sha256').update(source.replace(/\r\n/g, '\n')).digest('hex');
export const withdrawalVisibilityStatements = source.replace(/\r\n/g, '\n').trim()
  .replace(/^--[^\n]*\n/, '').split(/\n(?=(?:CREATE TABLE source_hidden_game|DROP VIEW visibility_denied_games|CREATE VIEW visibility_denied_games|CREATE TRIGGER source_mutation_record_hidden)\b)/)
  .map(statement => statement.trim().replace(/;$/, ''));

const select = (db, sql, ...params) => db.prepare(sql).bind(...params);
const maxWrites = 50;

async function readState(db) {
  const [state, view, columns, denied] = await Promise.all([
    select(db, `SELECT epoch,active_generation,
      (SELECT COUNT(*) FROM source_mutation_barrier WHERE outcome IS NULL) AS pending_source,
      (SELECT COUNT(*) FROM visibility_command WHERE source_revision IS NULL) AS pending_visibility,
      (SELECT COUNT(*) FROM source_mutation_barrier) AS commands
      FROM visibility_epoch WHERE slot=1`).first(),
    select(db, `SELECT name,sql FROM sqlite_schema WHERE name IN
      ('source_hidden_game','visibility_denied_games','source_mutation_record_hidden') ORDER BY name`).all(),
    select(db, "SELECT name FROM pragma_table_info('source_mutation_barrier') WHERE name='hidden_games_json'").all(),
    select(db, 'SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 51').all(),
  ]);
  assert.ok(state && state.pending_source === 0 && state.pending_visibility === 0 && state.commands <= 1000 &&
    denied.results.length <= 50, 'Visibility fence or inventory is outside the exact installer scope');
  return { state, objects: view.results, hasColumn: columns.results.length === 1, denied: denied.results };
}

function verifyInstalled(state) {
  const [, table, , view, trigger] = withdrawalVisibilityStatements;
  const expected = [['source_hidden_game', table], ['source_mutation_record_hidden', trigger], ['visibility_denied_games', view]];
  assert.ok(state.hasColumn && state.objects.length === expected.length &&
    state.objects.every(({ name, sql }, index) => name === expected[index][0] &&
      sql?.replace(/\s+/g, ' ') === expected[index][1].replace(/\s+/g, ' ')),
  'The live withdrawal visibility schema does not match the reviewed installer');
}

export async function installWithdrawalVisibility(db, input, hold, clock = Date.now) {
  assert.equal(input?.schemaSha256, withdrawalVisibilitySha256, 'Installer approval does not match the committed SQL bytes');
  assert.match(input.generation ?? '', /^[a-f0-9]{64}$/);
  assert.equal(withdrawalVisibilityStatements.length, 5, 'Unexpected reviewed installer statement count');
  const before = await readState(db);
  assert.ok(before.state.active_generation === input.generation && before.state.epoch === input.epoch,
    'The reviewed certificate and epoch changed');
  if (before.hasColumn || before.objects.length > 1) {
    verifyInstalled(before);
    return { outcome: 'withdrawal-visibility-already-installed', epoch: before.state.epoch, denied: before.denied.length };
  }
  const batchSha256 = migrationDigest({ purpose: 'install-withdrawal-visibility', ...input });
  const permit = await hold({ batchSha256, writes: maxWrites });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === maxWrites && clock() < permit.deadline,
    'No metered allowance for the exact withdrawal visibility installer');
  const confirmed = await readState(db);
  assert.deepEqual(confirmed, before, 'Visibility changed before installer transaction');
  assert.ok(clock() < permit.deadline, 'Installer permit expired');
  const results = await db.batch(withdrawalVisibilityStatements.map(sql => select(db, sql)));
  assert.ok(results.length === 5 && results.every(row => row.success && Number.isSafeInteger(row.meta?.rows_written)) &&
    results.reduce((sum, row) => sum + row.meta.rows_written, 0) <= maxWrites, 'Installer write readback did not verify');
  const after = await readState(db);
  assert.deepEqual(after.state, before.state, 'Installer changed live visibility state');
  assert.deepEqual(after.denied, before.denied, 'Installer changed incumbent deny membership');
  verifyInstalled(after);
  return { outcome: 'withdrawal-visibility-installed', epoch: after.state.epoch, denied: after.denied.length };
}
