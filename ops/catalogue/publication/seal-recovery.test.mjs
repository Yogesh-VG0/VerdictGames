import test from 'node:test';
import assert from 'node:assert/strict';
import { sealRecoverySlot, sealRecoveryDelay, assertSealRecovery } from './seal-recovery.mjs';

test('seal recovery respects the UTC delay, the original slot expiry and exact intent', () => {
  const at = Date.parse(sealRecoverySlot);
  assert.throws(() => sealRecoveryDelay(at - 1));
  assert.equal(sealRecoveryDelay(at), 785000);
  assert.equal(sealRecoveryDelay(at + 785000), 0);
  assert.throws(() => sealRecoveryDelay(at + 1800001));
  const input = { plan: 'p', stage: 's' };
  const env = { CATALOGUE_SERVING_STAGE_SLOT: sealRecoverySlot, CATALOGUE_PUBLICATION_SLOT: sealRecoverySlot,
    CATALOGUE_SERVING_ACTIVATION_INTENT: JSON.stringify({ ...input, candidate: 'other' }) };
  assert.throws(() => assertSealRecovery(env, input, at), /Rollover/);
  assert.throws(() => assertSealRecovery(env, input, at + 800000), /reviewed activation intent/);
  assert.throws(() => assertSealRecovery({ ...env, CATALOGUE_PUBLICATION_SLOT: '' }, input, at + 800000));
});
