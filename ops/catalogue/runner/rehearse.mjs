import assert from 'node:assert/strict';

export const closed = '683e0161-ae45-4c1c-a01d-d1a633ac833b';
export const slot = 'verdictgames-catalogue-browser-qa';

// Every call re-reads the live pointer. Never overwrite another release,
// including after an ambiguous POST timeout or an interrupted readback.
export async function rehearse({ active, deploy, inspect, candidate, proof, retain = false, base = closed, rollback = () => closed, now = Date.now }) {
  assert.match(candidate, /^[a-f0-9-]{36}$/);
  assert.ok(candidate !== closed && candidate !== proof.id);
  assert.equal(proof.active, false);
  assert.equal(proof.closedVersion, closed);
  assert.equal(proof.status, 'verified-private-upload');
  assert.equal(proof.expires - proof.capturedAt, 21600000);
  assert.match(proof.generation, /^[a-f0-9]{64}$/);
  assert.ok(proof.capturedAt <= now() && proof.expires > now() + 10800000);
  if (!retain) assert.equal(base, closed);
  assert.notEqual(base, candidate);
  assert.equal(await active(), base);
  let serving = false;
  const documents = [];
  try {
    await deploy(candidate);
    assert.equal(await active(), candidate);
    for (const family of ['game', 'developers']) {
      const row = await inspect(family);
      assert.equal(row.path, family === 'game' ? '/game/portal-2' : '/developers/wooden-crow');
      assert.equal(row.generation, proof.generation);
      assert.equal(row.expires, proof.expires);
      assert.ok(Number.isSafeInteger(row.length) && row.length > 0 && row.length <= 2000000);
      assert.ok(now() < row.expires);
      documents.push({ path: row.path, length: row.length });
    }
    assert.equal(await active(), candidate);
    serving = retain;
  } finally {
    if (!serving) {
      const current = await active();
      const target = rollback();
      assert.ok(target === closed || target === base);
      if (current === candidate) {
        await deploy(target);
        assert.equal(await active(), target);
      } else assert.equal(current, base);
    }
  }
  return { ...proof, candidate, documents, serving, restored: serving ? null : closed, completedAt: now(), public: false };
}

export async function restoreInterrupted({ active, deploy, version, verify }) {
  const id = await active();
  if (id === closed) return false;
  const data = await version(id);
  assert.equal(data.id, id);
  assert.match(data.annotations?.['workers/tag'] ?? '', /^isolated-check-[0-9]+$/);
  await verify(data);
  assert.equal(await active(), id);
  await deploy(closed);
  assert.equal(await active(), closed);
  return true;
}
