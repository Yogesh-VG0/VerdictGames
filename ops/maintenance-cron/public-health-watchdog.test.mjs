import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { healthDecision } from './public-health-watchdog.mjs';
import { dispatchScheduled } from './worker.mjs';
import { workflowCron } from './slots.mjs';

const at = Date.parse('2026-12-29T03:29:00Z');
const run = (minutes, overrides = {}) => ({
  id: 52433005598, workflow_id: 460313783, path: '.github/workflows/public-page-health.yml',
  head_branch: 'main', created_at: new Date(at - minutes * 60000).toISOString(),
  status: 'completed', conclusion: 'success', ...overrides,
});

test('public health fallback respects in-flight work, fresh checks and failed-run cooldown', () => {
  assert.equal(healthDecision([run(80), run(10)], at), 'recent');
  assert.equal(healthDecision([run(90), run(110, {status:'queued'})], at), 'busy');
  assert.equal(healthDecision([run(179, {conclusion:'failure'})], at), 'cooldown');
  assert.equal(healthDecision([run(180, {conclusion:'failure'})], at), 'overdue');
  assert.equal(healthDecision([run(45)], at), 'overdue');
  for (const runs of [null, [], [run(-1)], [run(400,{workflow_id:123})],
    [run(55,{head_branch:'other'})], [run(70,{path:'.github/workflows/scheduled-maintenance.yml'})]])
    assert.throws(() => healthDecision(runs, at));
});

const env = {
  ENABLE_EXTERNAL_CRON: 'true', PUBLIC_HEALTH_WATCHDOG: 'enabled',
  GITHUB_DISPATCH_APP_CLIENT_ID: 'test_client', GITHUB_DISPATCH_APP_INSTALLATION_ID: '123',
  GITHUB_DISPATCH_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength:2048 })
    .privateKey.export({ format:'pem', type:'pkcs8' }),
};
const workflow = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/460313783';
function probe({ mode = 'enabled', time = at, status = 204, stale = false } = {}) {
  const calls = [];
  const result = dispatchScheduled({ scheduledTime:time, cron:workflowCron, noRetry() {} },
    {...env, PUBLIC_HEALTH_WATCHDOG:mode}, {
      now: () => time + (stale && calls.length === 2 ? 301000 : 0),
      async send(url, req) {
        assert.equal(req.redirect, 'manual');
        calls.push(url);
        if (calls.length === 1) {
          assert.equal(url, 'https://api.github.com/app/installations/123/access_tokens');
          return Response.json({ token:'fixture', permissions:{actions:'write'},
            expires_at:new Date(time + 3600000).toISOString(), repositories:[{id:1171551215}] }, {status:201});
        }
        assert.equal(req.headers.Authorization, 'Bearer fixture');
        if (calls.length === 2) {
          assert.equal(url, workflow + '/runs?branch=main&per_page=3');
          assert.equal(req.method, 'GET');
          return Response.json({workflow_runs:[run(80)]});
        }
        assert.equal(url, workflow + '/dispatches');
        assert.equal(req.method, 'POST');
        assert.deepEqual(JSON.parse(req.body), {ref:'main'});
        return new Response(null,{status});
      },
    });
  return {calls,result};
}

test('only an enabled idle tick can request the pinned read-only health workflow', async () => {
  for (const [mode, count] of [['off',0],['observe',2],['enabled',3]]) {
    const {calls,result} = probe({mode});
    await result;
    assert.equal(calls.length,count);
  }
  // 03:37 remains reserved for discovery. The ordinary 04:37 tick is idle.
  for (const [delay,count] of [[8,0],[68,3]]) {
    const {calls,result} = probe({time:at + delay * 60000});
    await result;
    assert.equal(calls.length,count);
  }
  const expired = probe({stale:true});
  await assert.rejects(expired.result,/expired/);
  assert.equal(expired.calls.length,2);
  for (const status of [302,429,503]) {
    const {calls,result} = probe({status});
    await assert.rejects(result,/dispatch HTTP/);
    assert.equal(calls.length,3);
  }
});

test('temporarily avoids filling deliberate two-hour health gaps',()=>{
 const atTime=(now,age)=>healthDecision([run(0,{created_at:new Date(now-age*60000).toISOString()})],now);
 assert.equal(atTime(Date.parse('2027-01-05T15:37Z'),80),'recent');
 assert.equal(atTime(Date.parse('2027-01-05T15:37Z'),120),'overdue');
 assert.equal(atTime(Date.parse('2027-01-22T00:37Z'),80),'overdue');
});
