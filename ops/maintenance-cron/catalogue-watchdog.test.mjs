import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryDecision, watchCatalogue } from './catalogue-watchdog.mjs';

const now = Date.now();
const run = (minutes, conclusion = 'success', id = 1) => ({
  id, head_branch: 'main', created_at: new Date(now - minutes * 60000).toISOString(), conclusion, status: 'completed',
});
const checkpoint = { expired: false, name: 'sealed-source-v1', size_in_bytes: 7000000, workflow_run: { id: 1 } };

test('missed or late work gets a bounded repair with no overlapping source reads', () => {
  const prior = run(200);
  assert.equal(recoveryDecision([run(194)], checkpoint, now), 'current');
  assert.equal(recoveryDecision([prior], checkpoint, now), 'recover');
  assert.equal(recoveryDecision([{...run(30), status:'queued'}, prior], checkpoint, now), 'busy');
  assert.equal(recoveryDecision([run(39,'failure',2), prior], checkpoint, now), 'cooldown');
  assert.equal(recoveryDecision([run(60,'failure',3),run(120,'failure',2),prior], checkpoint, now), 'limited');
  for (const value of [null, {...checkpoint, expired:true}, {...checkpoint, size_in_bytes:0}, {...checkpoint, workflow_run:{id:2}}])
    assert.equal(recoveryDecision([prior], value, now), 'missing');
  assert.equal(recoveryDecision([run(48*60)], checkpoint, now), 'missing');
});

test('watchdog dispatches only incremental repair and never bootstraps or renders', async () => {
  for (const mode of ['observe', 'enabled']) {
    const posts = [];
    const send = async (url, req) => {
      assert.equal(req.redirect, 'manual');
      if (req.method === 'POST') {
        posts.push(JSON.parse(req.body));
        return new Response(null, { status: 204 });
      }
      return Response.json(url.includes('artifacts') ? { artifacts: [checkpoint] } : { workflow_runs: [run(240)] });
    };
    const out = await watchCatalogue({ CATALOGUE_WATCHDOG: mode }, { send, now: () => now, credential: async () => 'test' });
    assert.equal(out, 'recover');
    assert.deepEqual(posts, mode === 'observe' ? [] : [{ref:'main',inputs:{watchdog:true}}]);
  }
});
