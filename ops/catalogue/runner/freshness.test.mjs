import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyFreshness } from './freshness.mjs';

const proof = { run: '1', commit: 'a'.repeat(40), id: 'remote', generation: 'd'.repeat(64),
  status: 'verified-private-upload', active: false, verifiedAt: 1000, expires: 21600000 };
const record = { run: proof.run, commit: proof.commit, generation: proof.generation,
  upload: proof.id, started: 1100, checked: 2000, queries: 78, bytes: 13500 };

test('post-upload observation must cover this run, revision, generation and immutable upload', () => {
  assert.equal(verifyFreshness(proof, record, 3000), record);
  for (const key of ['run','commit','generation','upload'])
    assert.throws(() => verifyFreshness(proof, { ...record, [key]: 'other' }, 3000));
  for (const change of [{ active: true }, { expires: 10803000 }, { verifiedAt: 1101 }, { status: 'pending' }])
    assert.throws(() => verifyFreshness({ ...proof, ...change }, record, 3000));
});

test('a delayed activation or exceeded cumulative budget invalidates the observation', () => {
  assert.throws(() => verifyFreshness(proof, record, 121100));
  for (const change of [{ started: 999 }, { checked: 1099 }, { checked: 3001 },
    { queries: 96 }, { bytes: 1000001 }, { bytes: NaN }, { queries: null }])
    assert.throws(() => verifyFreshness(proof, { ...record, ...change }, 3000));
});
