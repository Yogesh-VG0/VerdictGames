import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monitorReceipts } from './monitor-receipts.mjs';

const date = n => new Date(Date.UTC(2026, 11, 26, 1, n)).toISOString();
const run = (n, conclusion = 'success') => ({
  workflowDatabaseId: 460313783, databaseId: 100 + n, attempt: 1,
  headBranch: 'main', event: 'schedule', createdAt: date(n), updatedAt: date(n),
  status: conclusion ? 'completed' : 'in_progress', conclusion,
});
const check = (runs, n, previous) => monitorReceipts({ monitor: 'public', runs, observedAt: date(n), previous });

test('stale success cannot clear an incident, fresh completion resolves once', () => {
  const a = check([run(0,'failure')], 1);
  assert.equal(a.transition, 'opened');
  const b = check([run(2)], 40, a.state);
  assert.deepEqual(b.reasons, ['cadence-gap']);
  assert.equal(b.transition, null);
  const c = check([run(41,''),run(2)], 42, b.state);
  assert.equal(c.state.incident, a.incidentKey);
  const d = check([run(41)], 43, c.state);
  assert.equal(d.transition, 'resolved');
  assert.equal(d.incidentKey, a.incidentKey);
  assert.equal(check([run(41)],44,d.state).transition,null);
});

test('bounded runs report lower bounds, delays, cancellations and no data separately', () => {
  const a = check([run(2,'failure'),run(1,'failure')], 45);
  assert.equal(a.consecutiveFailures, 2);
  assert.equal(a.sampleLimited, true);
  assert.deepEqual(a.reasons, ['cadence-gap','failure']);
  assert.deepEqual(check([],46,a.state).reasons,['no-receipts']);
  assert.deepEqual(check([run(1,'cancelled')],3).reasons,['incomplete']);
  assert.deepEqual(check([run(1,'')],12).reasons,['unfinished']);
});

test('untrusted, duplicate, replayed or reordered receipts never establish recovery', () => {
  for (const patch of [{event:'workflow_dispatch'}, {attempt:2}, {headBranch:'dev'},
    {workflowDatabaseId:442120840}, {updatedAt:date(9)}, {status:'queued'}]) {
    assert.throws(() => check([{...run(1), ...patch}],2));
  }
  assert.throws(() => check([run(0),run(1)],2));
  assert.throws(() => check([run(1),run(1)],2));
  assert.throws(() => check([run(1)],4,check([run(2)],3).state));
});
