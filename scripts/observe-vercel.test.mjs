import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeVercel} from './observe-vercel.mjs';
import {readFileSync} from 'node:fs';

const chunk='abcdefgh.js';
const pages=[
  '<script src="/_next/static/immutable/chunks/abcdefgh.js"></script>'+
  Array.from({length:30},(_,i)=>'<a href="/game/g'+i+'">Game</a>').join('')+'</html>',
  '<title>Palworld</title></html>',
  '{"success":false}',
];
function run(change=()=>{},options={}){
  let index=0;
  return observeVercel({chunk,clock:()=>100,send:async(url,init)=>{
    const i=index++;
    assert.equal(init.redirect,'manual');
    assert.equal(url,'https://www.verdict.games'+['/','/game/palworld','/api/auth/me'][i]);
    const r={body:pages[i],status:i===2?401:200,headers:{'x-vercel-id':'test','content-type':'text/html',
      age:'315','x-vercel-cache':i===2?'MISS':'STALE','cache-control':i===2?'private, no-store':'public'}};
    change(i,r);
    return new Response(r.body,r);
  },...options});
}
test('accepts a populated Home during refresh without a Cloudflare lease',async()=>{
  assert.deepEqual(await run(),{chunk,at:100,edge:'STALE',age:315,games:30,detail:true,denied:true});
});
test('a missing pin, competing policy or Cloudflare build expectation prevents sampling',async()=>{
  for(const options of [{chunk:''},{policy:'on'},{expectedBuild:'a'}])await assert.rejects(run(undefined,options),/configuration/);
});
test('rejects mismatched origin, stale regeneration, broken details and anonymous leaks',async()=>{
  for(const [index,alter] of [[0,r=>delete r.headers['x-vercel-id']],[0,r=>r.headers.age='3601'],
    [0,r=>r.body=r.body.replace(chunk,'wrong.js')],[0,r=>r.body=r.body.slice(0,-10)],
    [1,r=>r.body='<title>Missing</title></html>'],[2,r=>r.status=200],
    [2,r=>r.headers['x-vercel-cache']='HIT'],[2,r=>r.body='{"data":{"private":true}}']]){
    await assert.rejects(run((i,r)=>{if(i===index)alter(r);}));
  }
});
test('diagnoses the failed probe without publishing response content or arbitrary errors', async () => {
  const { deliveryFailure } = await import('./observe-vercel.mjs');
  for (const [index,alter,reason] of [
    [0,r=>r.headers.age='3601','home regeneration'],
    [0,r=>r.body=r.body.replace(chunk,'wrong.js'),'home asset pin'],
    [0,r=>r.headers['set-cookie']='private','home provider or cookie'],
    [1,r=>r.status=429,'detail HTTP 429'],
    [1,r=>r.body='<title>private</title></html>','detail identity'],
    [2,r=>r.body='{"success":true}','anonymous denial body'],
    [2,r=>r.body='{"success":false,"data":false}','anonymous denial body'],
    [2,r=>r.body='private','anonymous denial body'],
    [2,r=>r.headers['cache-control']='private, no-store-fake','anonymous cache policy'],
  ]) {
    await assert.rejects(run((i,r)=>{ if(i===index)alter(r); }),error => deliveryFailure(error) === reason);
  }
  await assert.rejects(run(undefined,{send:async()=>{throw Error('private');}}),
    error => deliveryFailure(error) === 'home transport');
  assert.equal(deliveryFailure(Error('private')), 'unclassified');
});

test('Vercel sampling cannot request a paired renewal',()=>{
  const workflow=readFileSync('.github/workflows/scheduled-maintenance.yml','utf8');
  const job=workflow.slice(workflow.indexOf('needs: [resolve, run, public-expiry]'),workflow.indexOf('uses: ./.github/workflows/prepare-protected-pair.yml'));
  assert.match(job,/if: >-\s+vars\.VERDICT_VERCEL_HOME_CHUNK == '' &&/);
});
import { measuredObservation } from './observe-vercel-latency.mjs';

test('latency uses the three existing reads without logging sensitive response material', async () => {
  const ticks=[0,123.2,130,501.9,510,2090];
  let count=0;
  const sample=await measuredObservation({chunk},async()=>{
    const i=count++;
    return new Response(pages[i],{status:i===2?401:200,headers:{
      'x-vercel-id':'hidden-trace','content-type':'text/html','age':'45',
      'x-vercel-cache':i===2?'MISS':'HIT','cache-control':i===2?'private, no-store':'public',
    }});
  },()=>ticks.shift());
  assert.equal(count,3);
  assert.deepEqual(sample.headersMs,{home:123,detail:372,anonymous:1580});
  assert.ok(!JSON.stringify(sample).includes('hidden-trace'));
  await assert.rejects(measuredObservation({chunk},async()=>new Response('offline',{status:503})));
});

import {history} from './public-timing-history.mjs';

test('timing windows exclude partial, duplicate, missing and expired hours',()=>{
  const h = 3600000;
  const sample = {at:1001*h,chunk,edge:'HIT',age:1,headersMs:{home:5,detail:6,anonymous:7}};
  const row = (slot,n)=>[slot*h,chunk,'HIT',14,n,n+1,n+2];
  const {rows,windows} = history(sample,[row(1000.5,999),row(1000,10),row(999,20),row(998,30),
    row(833,40),row(832,50),row(281,60),row(280,70)]);
  assert.equal(rows.length,7);
  assert.deepEqual(windows[0],{hours:168,observed:4,missing:164,homeChunks:1,homeHits:4,
    p75HeadersMs:{home:30,detail:31,anonymous:32}});
  assert.equal(windows[1].observed,6);
  assert.equal(windows[1].p75HeadersMs.home,50);
  assert.equal(history(sample,[]).windows[0].p75HeadersMs.detail,null);
  for(const invalid of [row(900,-1),[...row(901,1),'private'],[1,'invalid']])
    assert.throws(()=>history(sample,[invalid]));
});

import {dailyHealth} from './check-health-schedule.mjs';

test('daily monitor flags a missed slot even after yesterday ran eight hours late',()=>{
  const now=Date.parse('2026-12-29T17:07:00Z');
  const run={workflow_id:442120840,path:'.github/workflows/catalogue-health.yml',event:'schedule',
    head_branch:'main',head_repository:{full_name:'Yogesh-VG0/VerdictGames'},id:1,run_attempt:1,
    created_at:'2026-12-29T00:17:00Z',updated_at:'2026-12-29T00:18:00Z',status:'completed',conclusion:'success'};
  assert.equal(dailyHealth([run],now-1).status,'passed');
  assert.equal(dailyHealth([run],now).status,'overdue');
  const fresh={...run,id:2,created_at:'2026-12-29T16:50:00Z',updated_at:'2026-12-29T16:51:00Z'};
  assert.equal(dailyHealth([run,fresh],now).status,'passed');
  assert.equal(dailyHealth([{...fresh,run_attempt:2}],now).status,'overdue');
  assert.equal(dailyHealth([{...fresh,conclusion:'failure'}],now).status,'failed');
  const busy={...fresh,status:'queued',conclusion:null};
  assert.equal(dailyHealth([busy],now).status,'stalled');
  assert.equal(dailyHealth([busy],now-600000).status,'pending');
  for(const invalid of [{event:'workflow_dispatch'},{head_branch:'other'},{workflow_id:1},{updated_at:'2030-01-01'}])
    assert.throws(()=>dailyHealth([{...fresh,...invalid}],now));
});

import { duplicateDeliveryProbe } from './observe-vercel.mjs';

test('only the duplicate scheduled maintenance CLI probe is retired',()=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_JOB:'public-expiry',VERDICT_VERCEL_HOME_CHUNK:chunk,
    GITHUB_WORKFLOW_REF:'Yogesh-VG0/VerdictGames/.github/workflows/scheduled-maintenance.yml@refs/heads/main'};
  assert.equal(duplicateDeliveryProbe(env),true);
  for(const key of Object.keys(env)) assert.equal(duplicateDeliveryProbe({...env,[key]:''}),false);
  assert.equal(duplicateDeliveryProbe({...env,CATALOGUE_PAIR_POLICY_ENABLED:'yes'}),false);
});

test('an overdue STALE Home gets one fully validated confirmation only in timing checks',async()=>{
  for(const age of ['23','3601']){
    const calls=[];
    let waits=0;
    const attempt=measuredObservation({chunk},async url=>{
      const path=new URL(url).pathname;
      calls.push(path);
      const i=['/','/game/palworld','/api/auth/me'].indexOf(path);
      return new Response(pages[i],{status:i===2?401:200,headers:{
        'x-vercel-id':'test','content-type':'text/html',age:calls.length===1?'3601':age,
        'x-vercel-cache':i===2?'MISS':'STALE','cache-control':i===2?'private, no-store':'public'}});
    },()=>0,async ms=>{assert.equal(ms,8000);waits++});
    if(age==='23'){
      assert.equal((await attempt).age,23);
      assert.deepEqual(calls,['/','/','/game/palworld','/api/auth/me']);
    }else{
      await assert.rejects(attempt,/home regeneration/);
      assert.deepEqual(calls,['/','/']);
    }
    assert.equal(waits,1);
  }
});
