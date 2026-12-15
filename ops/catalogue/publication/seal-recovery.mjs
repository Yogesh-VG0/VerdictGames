import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isFreshSlot } from '../../maintenance-cron/slots.mjs';

// The first regular player slot after rollover falls outside this signature.
// Reuse one durable maintenance claim only for a fully populated stage.
export const sealRecoverySlot = '2026-12-16T00:17:00.000Z';
const opens = Date.parse('2026-12-16T00:30:05Z');

export function sealRecoveryDelay(now) {
  assert.ok(isFreshSlot(sealRecoverySlot, now), 'Expired or premature recovery claim');
  return Math.max(0, opens - now);
}

export function assertSealRecovery(env, input, now) {
  assert.equal(sealRecoveryDelay(now), 0, 'Rollover protection still active');
  assert.equal(env.CATALOGUE_PUBLICATION_SLOT, sealRecoverySlot);
  assert.equal(env.CATALOGUE_SERVING_STAGE_SLOT, sealRecoverySlot);
  const intent = JSON.parse(env.CATALOGUE_SERVING_ACTIVATION_INTENT);
  assert.deepEqual(Object.keys(intent).sort(), ['candidate', 'plan', 'stage']);
  assert.equal(input.plan, intent.plan);
  assert.equal(input.stage, intent.stage);
  const digest = createHash('sha256').update(JSON.stringify([intent.candidate, intent.stage, intent.plan])).digest('hex');
  assert.equal(digest, '9ffe539d630153489679b22949c6037c538fbf51fb727f6b442acbb9bddc8978',
    'Recovery is limited to the reviewed activation intent');
}
