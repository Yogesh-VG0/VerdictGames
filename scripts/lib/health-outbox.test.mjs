import test from 'node:test';
import assert from 'node:assert/strict';
import { observeHealth, acknowledgeHealth } from './health-outbox.mjs';

const time = n => Date.UTC(2026, 11, 26, 1, n);
const date = n => new Date(time(n)).toISOString();
const run = (n, conclusion = 'success', workflowDatabaseId = 460313783) => ({
  workflowDatabaseId, databaseId:100+n, attempt:1, headBranch:'main', event:'schedule',
  createdAt:date(n), updatedAt:date(n), status:conclusion ? 'completed' : 'in_progress', conclusion,
  name:'private data never included',
});
const observe = (runs, n, state) => observeHealth({monitor:'public',runs,observedAt:date(n)},state);
const restart = state => JSON.parse(JSON.stringify(state));
const receipt = key => ({key, status:'delivered', at:time(50)});

test('public detector waits for confirmation, delivers once and resolves only after successful completion', () => {
  const runs=[run(20,'failure'),run(1,'failure')];
  const first=observe(runs.slice(1),2);
  assert.equal(first.queue.length,0);
  const failed=observe(runs,21,restart(first));
  const retried=observe(runs,22,restart(failed));
  assert.equal(retried.queue.length,1);
  assert(!JSON.stringify(retried).includes('private data'));
  const pending=observe([run(24,''),...runs],25,retried);
  assert.deepEqual(pending.queue,failed.queue);
  const recovered=observe([run(24),...runs],26,restart(pending));
  assert.equal(recovered.queue.length,2);
  const [open,close]=recovered.queue;
  assert.equal(open.severity,'critical');
  assert.equal(close.severity,'resolved');
  for(const invalid of [receipt(close.key), {...receipt(open.key),status:'accepted'},
    {...receipt(open.key),at:time(1)}]) assert.throws(()=>acknowledgeHealth(recovered,invalid));
  const sent=new Map();
  function mockDelivery(event) {
    if (!sent.has(event.key)) sent.set(event.key,receipt(event.key));
    return sent.get(event.key);
  }
  mockDelivery(open); // interruption before checkpoint
  const next=acknowledgeHealth(restart(recovered),mockDelivery(open));
  assert.throws(()=>acknowledgeHealth(next,receipt(open.key)));
  const done=acknowledgeHealth(next,mockDelivery(next.queue[0]));
  assert.equal(sent.size,2);
  assert.equal(observe([run(24)],51,restart(done)).queue.length,0);
});

test('daily failure opens immediately and a stale success cannot resolve it', () => {
  const daily=(runs,n,state)=>observeHealth({monitor:'catalogue',runs,observedAt:date(n)},state);
  const failed=daily([run(0,'failure',442120840)],1);
  assert.equal(failed.queue.length,1);
  const gap=daily([run(1,'success',442120840)],1500,failed);
  assert.deepEqual(gap.queue,failed.queue);
  assert.throws(()=>observe([],1501,gap));
});

test('a green run with a missed cadence is distinct from failure and preserves the delivery key', () => {
  const first=observe([run(0)],31);
  assert.equal(first.queue[0].reason,'cadence-gap');
  const aged=observe([run(0)],75,restart(first));
  assert.deepEqual(aged.queue,first.queue);
  const pending=observe([run(76,''),run(0)],77,aged);
  assert.deepEqual(pending.queue,first.queue);
  const success=observe([run(76),run(0)],78,pending);
  assert.equal(success.queue.length,2);
  assert.equal(success.queue[1].reason,'fresh-success');
});

test('never discards undelivered openings or resolutions to make space', () => {
  let state;
  for(let n=0;n<4;n++){
    state=observe([run(100*n)],100*n+31,state);
    state=observe([run(100*n+40)],100*n+41,state);
  }
  assert.equal(state.queue.length,8);
  const saved=restart(state);
  assert.throws(()=>observe([run(400)],431,state),/undelivered/);
  assert.deepEqual(state,saved);
});
