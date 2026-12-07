import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readReviewedSteamRequest } from './run-reviewed-steam-score-correction.mjs';

const id = '44913bb1-2cb1-4629-8bc9-7c0bbceca498';
const valid = {
  sourceProject: 'vjzsvnaswronkctazarn',
  gameIds: [id],
  planSha256: 'a'.repeat(64),
  backupSha256: 'b'.repeat(64),
  successorSha256: 'c'.repeat(64),
  recoverySha256: 'd'.repeat(64),
  expiresAt: '2026-12-08T00:30:00Z',
};
const now = Date.parse('2026-12-08T00:00:00Z');

function apply(overrides = {}) {
  const bytes = JSON.stringify({ ...valid, ...overrides });
  return {
    STEAM_CORRECTION_MODE: 'apply',
    STEAM_CORRECTION_IDS: id,
    CATALOGUE_SOURCE_MUTATION_GUARD: '1',
    STEAM_CORRECTION_APPROVAL: bytes,
    STEAM_CORRECTION_APPROVAL_SHA256: createHash('sha256').update(bytes).digest('hex'),
  };
}

test('plan accepts only exact unique UUIDs without arming writes', () => {
  assert.deepEqual(readReviewedSteamRequest({ STEAM_CORRECTION_MODE: 'plan', STEAM_CORRECTION_IDS: id }), { mode: 'plan', ids: [id] });
  assert.throws(() => readReviewedSteamRequest({ STEAM_CORRECTION_MODE: 'plan', STEAM_CORRECTION_IDS: `${id},${id}` }), /distinct/);
});

test('apply is bound to the protected approval, exact games and three reviewed archive digests', () => {
  const env = apply();
  assert.equal(readReviewedSteamRequest(env, now).planSha256, valid.planSha256);
  assert.throws(() => readReviewedSteamRequest({ ...env, CATALOGUE_SOURCE_MUTATION_GUARD: '' }, now), /armed/);
  assert.throws(() => readReviewedSteamRequest({ ...env, STEAM_CORRECTION_APPROVAL: env.STEAM_CORRECTION_APPROVAL + ' ' }, now), /exact/);
  for (const change of [{ gameIds: [] }, { backupSha256: '' }, { recoverySha256: '' }, { successorSha256: '' },
    { expiresAt: '2026-12-07T23:59:59Z' }, { sourceProject: 'another-project' }]) {
    assert.throws(() => readReviewedSteamRequest(apply(change), now), /must bind/);
  }
});
