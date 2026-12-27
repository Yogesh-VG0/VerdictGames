import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { catalogueRevision, epoch } from '../../src/lib/catalogue-revision.mjs';
import ledger from '../../ops/catalogue/edge/visibility-status.mjs';
import publicHandler, { pilotApprovalClass } from './offline-ledger-entrypoint.mjs';

test('public ledger remains unchanged and cannot dispatch private approvals', async () => {
  assert.equal(publicHandler, ledger);
  for (const origin of [
    'https://gate.invalid',
    'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev',
  ]) {
    const response = await publicHandler.fetch(
      new Request(origin + '/check', { method: 'POST' }), {},
    );
    assert.equal(response.status, 404);
    assert.equal(await response.text(), '');
  }
});

test('only the ledger bundle chooses the publication and primary read', async () => {
  const path = '/game/fixture';
  const generation = randomBytes(32).toString('hex');
  const paths = [path];
  const Entry = pilotApprovalClass(class {}, {
    paths, generation, capturedAt: Date.now() - 500,
  });
  paths.push('/game/other');
  const check = (route, id = generation) => new Request('https://gate.invalid/check', {
    method: 'POST',
    headers: {
      'x-challenge': randomUUID(),
      'x-generation': id,
      'x-verdict-revision': catalogueRevision,
      'x-path': route,
    },
  });
  const entry = new Entry();
  let reads = 0;
  const sessions = [];
  entry.env = {
    VISIBILITY: {
      withSession(mode) {
        sessions.push(mode);
        return { prepare: () => ({ first: async () => {
          reads++;
          // The ledger reports a different withdrawal set.
          return { epoch, denied: '[]' };
        } }) };
      },
    },
  };
  assert.equal((await entry.fetch(check(path))).status, 503);
  entry.env.VERDICT_VISIBILITY_ACCESS = randomBytes(32).toString('hex');
  assert.equal((await entry.fetch(check('/game/other'))).status, 503);
  assert.equal((await entry.fetch(check(path, '0'.repeat(64)))).status, 503);
  assert.equal(reads, 0);
  for (let i = 0; i < 2; i++) {
    const response = await entry.fetch(check(path));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(await response.text(), '');
  }
  assert.equal(reads, 2);
  assert.deepEqual(sessions, ['first-primary', 'first-primary']);
});
