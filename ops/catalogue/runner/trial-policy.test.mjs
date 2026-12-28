import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeSlot, nextTrial } from './trial-policy.mjs';

const base = { GITHUB_REPOSITORY: 'Yogesh-VG0/VerdictGames', GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '123', GITHUB_EVENT_NAME: 'schedule',
  SOURCE_SCHEDULE: 'enabled', REHEARSAL_SERIES: 'private-v1', RUN_PRIVATE: 'true' };

test('only the enabled schedule or identified watchdog may run an unattended private trial', () => {
  authorizeSlot(base);
  const repair = { ...base, GITHUB_EVENT_NAME: 'workflow_dispatch', WATCHDOG: 'true',
    APP_ACTOR: '456', GITHUB_ACTOR_ID: '456' };
  authorizeSlot(repair);
  for (const diff of [{ APP_ACTOR: '' }, { GITHUB_ACTOR_ID: '457' }, { WATCHDOG: 'false' },
    { SOURCE_SCHEDULE: 'disabled' }, { RUN_PRIVATE: 'false' }, { REHEARSAL_SERIES: '' },
    { GITHUB_REF: 'refs/heads/test' }, { GITHUB_RUN_ATTEMPT: '2' }])
    assert.throws(() => authorizeSlot({ ...repair, ...diff }));
  assert.throws(() => authorizeSlot({ ...base, RUN_PRIVATE: 'false' }));
});

test('two verified checkpoints cap the private series and failures or close repeats cool down', () => {
  const now = Date.now();
  const a = { capturedAt: now - 180 * 60000, generation: 'a'.repeat(64) };
  const b = { capturedAt: now, generation: 'b'.repeat(64) };
  assert.ok(nextTrial([], now, 0));
  assert.ok(nextTrial([a], now, 1));
  assert.equal(nextTrial([b], now, 0), false);
  assert.equal(nextTrial([a], now, 2), false);
  assert.equal(nextTrial([a,b], now + 86400000, 0), false);
  assert.throws(() => nextTrial([b,a], now, 0));
  assert.throws(() => nextTrial([a,a], now, 0));
});
