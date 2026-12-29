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
    assert.deepEqual(posts, mode === 'observe' ? [] : [{ref:'main',inputs:{watchdog:'true'}}]);
  }
});

test('missing latest artifact uses a retained successful source, with cooldown and no bootstrap', async () => {
  const old = run(72 * 60, 'success', 11);
  const item = { ...checkpoint, expires_at: new Date(now+3600000).toISOString(),
    workflow_run: { id: 11, head_branch:'main' } };
  for (const problem of [false,true]) {
    const posts = [];
    const send = async (url, options) => {
      if (options.method === 'POST') {
        posts.push(JSON.parse(options.body));
        return new Response(null, { status:204 });
      }
      if (url.includes('artifacts?name')) return Response.json({ artifacts:[item] });
      if (url.includes('/artifacts')) return Response.json({artifacts:[]});
      if (url.includes('status=success')) return Response.json({workflow_runs:[old]});
      return Response.json({workflow_runs:[...(problem ? [run(5,'failure',21)] : []),run(300)]});
    };
    const result = await watchCatalogue({CATALOGUE_WATCHDOG:'enabled'}, {send, now:()=>now, credential:async ()=>'test'});
    assert.equal(result, problem ? 'cooldown' : 'recover');
    assert.deepEqual(posts,problem ? [] : [{ref:'main',inputs:{watchdog:'true'}}]);
  }
});

test('long scheduler outage with proven expiry can request recovery but never an unreserved export', async () => {
  const age = days => new Date(now - days * 86400000).toISOString();
  const old = { ...run(8 * 1440, 'success', 52403895298), updated_at: age(8) };
  const expired = { name:'sealed-source-v1', expired:true, created_at:age(8) };
  const marker = { name:'catalogue-rebuild-reservation-v1', created_at:age(30) };
  const page = (...artifacts) => ({ total_count:artifacts.length, artifacts });
  for (const scenario of ['expired','empty','observed','recent','reserved','partial','unknown','live','failure','queued']) {
    const posts = [];
    const send = async (url, req) => {
      if (req.method === 'POST') {
        posts.push(JSON.parse(req.body));
        return new Response(null, { status:204 });
      }
      if (url.includes('name=catalogue-rebuild')) return Response.json(scenario === 'reserved' ? page(marker) : page());
      if (url.includes('name=sealed-source')) {
        if (scenario === 'empty') return Response.json(page());
        if (scenario === 'partial') return Response.json({ ...page(expired), total_count: 2 });
        return Response.json(page({ ...expired, expired: scenario !== 'live' }));
      }
      if (url.includes('artifacts')) return Response.json(page());
      if (url.includes('status=success')) return Response.json({ workflow_runs: scenario === 'unknown' ? [] :
        [{ ...old, updated_at: scenario === 'recent' ? age(6) : age(8) }] });
      const runs = [old];
      if (scenario === 'failure') runs.unshift({ ...run(120,'failure',2), updated_at:age(0.1) });
      if (scenario === 'queued') runs.unshift({ ...run(1,'failure',2), status:'queued' });
      return Response.json({workflow_runs:runs});
    };
    const result = watchCatalogue({ CATALOGUE_WATCHDOG: scenario === 'observed' ? 'observe' : 'enabled' },
      { send, now:()=>now, credential:async ()=>'test' });
    if (['expired','empty','observed'].includes(scenario)) assert.equal(await result,'expired');
    else if (scenario === 'queued') assert.equal(await result,'busy');
    else await assert.rejects(result,/requires recovery/);
    assert.deepEqual(posts, ['expired','empty'].includes(scenario) ? [{ref:'main',inputs:{watchdog:'true'}}] : []);
  }
});

test('an early source-only receipt cannot postpone the independent service deadline', async () => {
  for (const minutes of [150,155,260]) {
    const posts = [];
    const clock = { name:'service-clock-v1-' + (now - minutes * 60000), workflow_run:{id:1},
      size_in_bytes:200,expired:false };
    const send = async (url,req) => {
      if(req.method==='POST'){
        posts.push(JSON.parse(req.body));
        return new Response(null,{status:204});
      }
      return Response.json(url.includes('artifacts') ? {artifacts:[checkpoint,clock]} : {workflow_runs:[run(55)]});
    };
    const result = await watchCatalogue({CATALOGUE_WATCHDOG:'enabled'},{send,now:()=>now,credential:async()=>'test'});
    assert.equal(result,minutes < 155 ? 'current':'recover');
    assert.equal(posts.length, minutes < 155 ? 0:1);
  }
  assert.equal(recoveryDecision([run(5)],{...checkpoint,serviceStarted:0},now),'cooldown');
  assert.equal(recoveryDecision([run(240)],{...checkpoint,serviceStarted:now},now),'recover');
});

test('compact history cannot authorize a repair across omitted failures or a concurrent start', async () => {
  for (const mode of ['current','limited','busy','recover','changed']) {
    const recent = [run(mode === 'current' ? 10 : 200), run(210,'failure',2), run(220,'cancelled',3)];
    const full = [...recent,run(240,mode === 'limited' ? 'failure' : 'success',4)];
    if (mode === 'busy') full.unshift({...run(1,null,5),status:'queued'});
    if (mode === 'changed') full.unshift(run(1,'success',5));
    const pages = [];
    let posts = 0;
    const send = async (url, options) => {
      if (options.method === 'POST') { posts++; return new Response(null,{status:204}); }
      if (url.includes('/artifacts')) {
        const id = url.includes('/runs/5/') ? 5 : 1;
        return Response.json({artifacts:[{...checkpoint,workflow_run:{id}}]});
      }
      const size = Number(new URL(url).searchParams.get('per_page'));
      pages.push(size);
      return Response.json({workflow_runs:size === 3 ? recent : full});
    };
    const task = watchCatalogue({CATALOGUE_WATCHDOG:'enabled'},{send,now:()=>now,credential:async ()=>'test'});
    if (mode === 'limited') await assert.rejects(task,/requires recovery/);
    else assert.equal(await task,mode === 'changed' ? 'current' : mode);
    assert.deepEqual(pages, mode === 'current' ? [3] : [3,10]);
    assert.equal(posts,mode === 'recover' ? 1 : 0);
  }
});


test('a missed wakeup has a second check without consuming a writer slot or replaying an accepted run', async () => {
  const { dispatchScheduled } = await import('./worker.mjs');
  const { workflowCron } = await import('./slots.mjs');
  const env = {ENABLE_EXTERNAL_CRON:'true',CATALOGUE_WATCHDOG:'enabled',GITHUB_ACTIONS_DISPATCH_TOKEN:'fixture'};
  const posts = [];
  let gets = 0;
  const invoke = (date, busy=false) => {
    const time = Date.parse(date);
    return dispatchScheduled({cron:workflowCron,scheduledTime:time,noRetry(){}}, env, {
      now:()=>time,
      async send(url, options) {
        if (options.method === 'POST') {
          assert.equal(url,'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/catalogue-source.yml/dispatches');
          posts.push(JSON.parse(options.body));
          return new Response(null,{status:204});
        }
        gets++;
        return Response.json(url.includes('/artifacts') ? {artifacts:[checkpoint]} :
          {workflow_runs:[{...run(230),created_at:new Date(time-230*60000).toISOString(),status:busy?'queued':'completed'}]});
      },
    });
  };
  assert.equal(await invoke('2026-12-29T03:51:00Z'),'recover');
  assert.equal(await invoke('2026-12-29T04:09:00Z', true),'busy');
  const before = gets;
  await invoke('2027-01-03T04:51:00Z');
  assert.equal(gets,before);
  assert.deepEqual(posts,[{ref:'main',inputs:{watchdog:'true'}}]);
});
