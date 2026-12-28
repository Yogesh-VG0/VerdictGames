import test from 'node:test';
import assert from 'node:assert/strict';
import { rehearse, restoreInterrupted, closed } from './rehearse.mjs';

const candidate = 'a'.repeat(36);
function setup() {
  let current = closed;
  const writes = [];
  const proof = { active: false, status: 'verified-private-upload', generation: '0'.repeat(64),
    capturedAt: 1, expires: 21600001, closedVersion: closed, id: 'b'.repeat(36) };
  return { candidate, proof, writes, now: () => 2, active: () => current,
    deploy(id) { current = id; writes.push(id); },
    inspect(family) { return { path: family === 'game' ? '/game/portal-2' : '/developers/wooden-crow',
      generation: proof.generation, expires: proof.expires, length: 12345 }; } };
}

test('read back both families and restore before issuing a receipt', async () => {
  const a = setup();
  const result = await rehearse(a);
  assert.deepEqual(a.writes, [candidate, closed]);
  assert.equal(result.documents.length, 2);
  assert.equal(result.public, false);
});

test('expire or drift before activation prevents writes', async () => {
  for (const change of [{ now: () => 10800002 }, { active: () => 'other' }]) {
    const a = setup();
    await assert.rejects(rehearse({ ...a, ...change }));
    assert.deepEqual(a.writes, []);
  }
});

test('restore after lost deploy response, failed probe, partial or old document', async () => {
  for (const mode of ['timeout','failed','partial','old']) {
    const a = setup();
    await assert.rejects(rehearse({ ...a,
      deploy(id) { a.deploy(id); if (mode === 'timeout' && id === candidate) throw Error(); },
      inspect(family) {
        if (mode === 'failed') throw Error();
        const row = a.inspect(family);
        if (family === 'developers') {
          if (mode === 'partial') row.length = 0;
          if (mode === 'old') row.generation = 'f'.repeat(64);
        }
        return row;
      },
    }));
    assert.deepEqual(a.writes, [candidate, closed]);
  }
});

test('never roll back a competing release, only recover a verified rehearsal', async () => {
  const a = setup();
  await assert.rejects(rehearse({ ...a, inspect() { a.deploy('other'); throw Error(); } }));
  assert.deepEqual(a.writes, [candidate, 'other']);
  const version = id => ({ id, annotations: { 'workers/tag': 'isolated-check-42' } });
  await assert.rejects(restoreInterrupted({ ...a, version, verify() { throw Error(); } }));
  await assert.rejects(restoreInterrupted({ ...a, version: id => ({ id }), verify() {} }));
  assert.equal(a.active(), 'other');
  assert.equal(await restoreInterrupted({ ...a, version, verify() {} }), true);
  assert.equal(a.active(), closed);
});
