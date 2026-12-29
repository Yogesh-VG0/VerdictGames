import assert from 'node:assert/strict';
import test from 'node:test';
import { closed, rehearse } from './rehearse.mjs';
import { committedService, planService, recoverBase, recoverCandidate, rollbackTarget } from './service.mjs';
import { authorizeSlot, originTrialGrant } from './trial-policy.mjs';

const browserProof = generation => ({generation,hydration:{generation, results:[
  {path:'/game/portal-2',width:1366,control:'login',files:23},
  {path:'/developers/wooden-crow',width:390,control:'search',files:22},
]}});

const hour = 3600000;
const now = 10 * hour;
const projection = 'f'.repeat(64);
const id = crypto.randomUUID();
const candidate = crypto.randomUUID();
const recovered = {id, run:'3', current:'e'.repeat(64), generation:'c'.repeat(64),
  capturedAt:now - 3 * hour, expires:now + 3 * hour, projection};
const trials = ['a','b'].map((key,i) => ({generation:key.repeat(64), run:String(i+1), total:8000,
  reused:7999, capturedAt:(1 + i * 3) * hour}));
const prior = {trials, service:recovered, client:{release:recovered,checked:{client:recovered.current}}};
const env = { GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames', GITHUB_REF:'refs/heads/main', GITHUB_RUN_ATTEMPT:'1',
  GITHUB_EVENT_NAME:'schedule', GITHUB_RUN_ID:'4', GITHUB_SHA:'1'.repeat(40), RUN_PRIVATE:'true',
  REHEARSAL_SERIES:'private-v1', SOURCE_SCHEDULE:'enabled', SERVICE_RUN:'true', SERVICE_POLICY:'isolated-v1' };

test('renew an unchanged generation on schedule only after both independent trials', () => {
  authorizeSlot(env);
  for (const change of [{SERVICE_POLICY:''},{GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_ACTOR_ID:'175027490'}])
    assert.throws(() => authorizeSlot({...env,...change}));
  assert.ok(planService({trials}, now, 0, true));
  assert.ok(planService(prior, now, 0, true));
  assert.equal(planService(prior, now, 0, false), false);
  assert.equal(planService({trials:trials.slice(0,1)}, now, 0, true), false);
  assert.equal(planService(prior, now - 2 * hour, 0, true), false);
  assert.equal(planService(prior, now, 2, true), false);
  assert.throws(() => planService({...prior, trials:[trials[0], {...trials[1],run:'1'}]},now,0,true));
  assert.throws(() => planService({...prior, service:{...recovered,current:'wrong'}},now,0,true));
});

test('preserve the active pointer through staging, retain only a verified replacement and bind the checkpoint', async () => {
  const generation = 'd'.repeat(64);
  const proof = {id:crypto.randomUUID(),run:'4',generation,commit:env.GITHUB_SHA,active:false,current:'e'.repeat(64),
    capturedAt:now, expires:now+6*hour, status:'verified-private-upload', closedVersion:closed};
  let live = id;
  const writes = [];
  const options = { candidate, proof, retain:true, base:id, now:()=>now, active:()=>live,
    deploy(version) { live=version; writes.push(version); },
    rollback:()=>rollbackTarget(id,recovered,projection,now),
    inspect(family) {
      assert.equal(live,candidate);
      return {generation,expires:proof.expires,length:20,path:family==='game'?'/game/portal-2':'/developers/wooden-crow'};
    }};
  const result = await rehearse(options);
  assert.equal(live,candidate);
  assert.deepEqual(writes,[candidate]);
  const record = {...result,binding:generation,browser:browserProof(generation)};
  const source = {client:{release:proof,checked:{client:proof.current}},uploadCheck:{...proof,stamp:{digest:projection}}};
  assert.equal(committedService(source,record,env).id,candidate);
  for (const browser of [{generation}, {...browserProof('old'),generation}, browserProof(generation)]) {
    if (browser.hydration?.generation === generation) browser.hydration.results[1].control = 'login';
    assert.throws(() => committedService(source,{...record,browser},env));
  }
  for(const change of [{binding:'wrong'},{serving:false},{run:'3'},{generation:'old'},{public:true}])
    assert.throws(()=>committedService(source,{...record,...change},env));
  live=id;
  await assert.rejects(rehearse({...options,inspect(){throw Error('browser missing');}}));
  assert.equal(live,id);
  await assert.rejects(rehearse({...options,inspect(){throw Error('withdrawn');},rollback:()=>closed}));
  assert.equal(live,closed);
  assert.equal(rollbackTarget(id,recovered,'x',now),closed);
  assert.equal(rollbackTarget(id,recovered,projection,recovered.expires),closed);
});

test('recover interrupted swaps only with matching owner and terminal run evidence', async () => {
  let live = candidate;
  const info = { id:4, status:'completed', conclusion:'failure', head_branch:'main',
    head_repository:{ full_name:env.GITHUB_REPOSITORY }, path:'.github/workflows/catalogue-source.yml' };
  const options = { active:()=>live, deploy:v=>{live=v;}, version:async v=>({id:v,annotations:{'workers/tag':'isolated-live-4'}}),
    verify(){},prior:recovered,lookup:async()=>info,now:()=>now };
  for(const diff of [{status:'in_progress'},{head_branch:'other'},{id:5},{conclusion:'success',updated_at:new Date(now).toISOString()}]){
    await assert.rejects(recoverBase({...options,lookup:async()=>({...info,...diff})}));
    assert.equal(live,candidate);
  }
  assert.equal(await recoverBase(options),closed);
  live=candidate;
  const attempt = {...options,candidate,base:id,projection,prior:{...recovered,expires:Date.now()+hour}};
  assert.equal(await recoverCandidate(attempt),true);
  assert.equal(live,id);
  assert.equal(await recoverCandidate(attempt),false);
  live=candidate;
  await recoverCandidate({...attempt,projection:'different'});
  assert.equal(live,closed);
});

test('checkpoint persistence preserves the original service deadline through source-only jobs', async t => {
  const {mkdtempSync,readFileSync,writeFileSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {fileURLToPath}=await import('node:url');
  const {execFileSync}=await import('node:child_process');
  const {createHash,randomBytes}=await import('node:crypto');
  const {sealSource,restoreSource}=await import('../../../scripts/lib/catalogue-hosted-source.mjs');
  const cwd=mkdtempSync(join(tmpdir(),'service-run-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const secret=randomBytes(32).toString('hex');
  const at=Date.now()-1000;
  const generation='b'.repeat(64);
  const baseline={started:at*1000,rows:[]};
  const pinnedDigest=createHash('sha256').update(JSON.stringify(baseline)).digest('hex');
  const release={generation,capturedAt:at,expires:at+6*hour};
  const record={...release,run:env.GITHUB_RUN_ID,commit:env.GITHUB_SHA,current:'c'.repeat(64),
    candidate,serving:true,restored:null,public:false,documents:[{},{}],binding:generation,browser:browserProof(generation)};
  const source={baseline,pinnedDigest,trials,client:{release,checked:{client:record.current}},
    uploadCheck:{run:record.run,commit:record.commit,generation,stamp:{digest:projection}}};
  const file=join(cwd,'source.enc');
  writeFileSync(file,sealSource(source,secret));
  writeFileSync(join(cwd,'private-rehearsal.json'),JSON.stringify(record));
  function commit(dir,service) {
    execFileSync(process.execPath,[fileURLToPath(new URL('./commit-service.mjs',import.meta.url))],
      { cwd:dir,env:{...env,SERVICE_RUN:service,SOURCE_KEY:secret,GITHUB_OUTPUT:join(dir,'outputs')} });
    assert.equal(readFileSync(join(dir,'outputs'),'utf8'),'captured='+at+'\n');
  }
  commit(cwd,'true');
  const saved=restoreSource(readFileSync(file),secret);
  assert.equal(saved.service.id,candidate);
  const later=mkdtempSync(join(cwd,'later-'));
  writeFileSync(join(later,'source.enc'),sealSource({...saved,uploadCheck:undefined},secret));
  commit(later,'false');
  assert.deepEqual(readFileSync(join(cwd,'service-clock.json')),readFileSync(join(later,'service-clock.json')));
});

test('requalification after checkpoint loss only retires an expired or failed owned deployment', async () => {
  for (const mode of ['live', 'check']) {
    let live = candidate;
    const writes = [];
    const info = {id:4, status:'completed', conclusion:'success', head_branch:'main',
      head_repository:{full_name:env.GITHUB_REPOSITORY}, path:'.github/workflows/catalogue-source.yml',
      updated_at:new Date(now - 6 * hour + 1).toISOString()};
    const options = {active:()=>live, deploy:v=>{writes.push(v); live=v;}, prior:null,
      version:async v=>({id:v,annotations:{'workers/tag':'isolated-'+mode+'-4'}}),
      verify(){},lookup:async()=>info,now:()=>now};
    await assert.rejects(recoverBase(options));
    info.updated_at = new Date(now - 6 * hour).toISOString();
    for (const diff of [{path:'other'},{head_repository:null},{status:'queued'},{id:12}]) {
      await assert.rejects(recoverBase({...options,lookup:async()=>({...info,...diff})}));
    }
    await assert.rejects(recoverBase({...options,lookup:async()=>{live=id;return info;}}));
    assert.deepEqual(writes,[]);
    live=candidate;
    assert.equal(await recoverBase(options),closed);
    assert.equal(await recoverBase(options),closed);
    assert.deepEqual(writes,[closed]);
  }
});

test('HTTP canary is opt-in only on scheduled retained services with an independent credential', () => {
  const origin = {...env, ORIGIN_TRIAL:'two-pages-v1', ORIGIN_TRIAL_KEY:'d'.repeat(64), LEDGER_READ:'e'.repeat(64)};
  assert.deepEqual(originTrialGrant(env,projection),{});
  for (const change of [{SERVICE_RUN:''},{GITHUB_EVENT_NAME:'workflow_dispatch'},{ORIGIN_TRIAL:''},
    {ORIGIN_TRIAL_KEY:origin.LEDGER_READ},{ORIGIN_TRIAL_KEY:''},{ORIGIN_TRIAL_KEY:projection}])
    assert.throws(()=>originTrialGrant({...origin,...change},projection));
  assert.deepEqual(originTrialGrant(origin,projection),{
    CATALOGUE_TRIAL_ACCESS:{type:'secret_text',text:projection+':'+origin.ORIGIN_TRIAL_KEY},
  });
});
