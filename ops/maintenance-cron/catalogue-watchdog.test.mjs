import test from 'node:test';
import assert from 'node:assert/strict';

test('retired source ticks never dispatch, even with the legacy flag enabled', async () => {
  const { dispatchScheduled } = await import('./worker.mjs');
  const { workflowCron } = await import('./slots.mjs');
  const env = { ENABLE_EXTERNAL_CRON:'true', CATALOGUE_WATCHDOG:'enabled', GITHUB_ACTIONS_DISPATCH_TOKEN:'fixture' };
  const calls = [];
  for (const date of ['2026-12-29T03:51:00Z','2026-12-29T04:09:00Z']) {
    const time = Date.parse(date);
    await dispatchScheduled({cron:workflowCron,scheduledTime:time,noRetry(){}}, env, {
      now:()=>time,
      async send(url) { calls.push(url); throw Error('Unexpected dispatch'); },
    });
  }
  assert.deepEqual(calls, []);
});
