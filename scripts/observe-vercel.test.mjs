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

import {sourceHealth} from './check-source-health.mjs';

test('an independent source check never treats a fresh checkpoint as a renewed service',()=>{
  const now=Date.parse('2026-12-29T08:37:00Z');
  const ago=minutes=>new Date(now-minutes*60000).toISOString();
  const success={id:7,head_repository:{full_name:'Yogesh-VG0/VerdictGames'},head_branch:'main',
    workflow_id:472136651,path:'.github/workflows/catalogue-source.yml',created_at:ago(10),
    run_attempt:1,status:'completed',conclusion:'success'};
  const source={name:'sealed-source-v1',workflow_run:{id:7},expired:false,expires_at:ago(-720),size_in_bytes:5000};
  const clock=age=>({...source,name:'service-clock-v1-'+(now-age*60000)});
  const observe=(artifacts,runs=[success])=>sourceHealth(path=>{
    if(path.startsWith('workflows/'))return {workflow_runs:runs};
    assert.equal(path,'runs/7/artifacts?per_page=10');
    return {artifacts,total_count:artifacts.length};
  },()=>now);
  assert.deepEqual(observe([source]),{run:7,sourceMinutes:10,serviceMinutes:null,issues:[]});
  assert.deepEqual(observe([source,clock(12)]).issues,[]);
  assert.deepEqual(observe([source,clock(240)]).issues,['retained service renewal overdue']);
  assert.deepEqual(observe([source,clock(360)]).issues,['retained service expired']);
  for(const clocks of [[clock(-1)],[clock(1),clock(2)],[{...clock(1),expired:true}],[{...clock(1),name:'service-clock-v1-x'}]])
    assert.deepEqual(observe([source,...clocks]).issues,['invalid service clock']);
  for(const artifacts of [[],[source,source],[{...source,workflow_run:{id:8}}],[{...source,size_in_bytes:0}]])
    assert.deepEqual(observe(artifacts).issues,['missing or invalid source checkpoint']);
  assert.deepEqual(observe([{...source,expires_at:ago(-10)}]).issues,['checkpoint near expiry']);
  assert.deepEqual(observe([source],[{...success,created_at:ago(195)}]).issues,['source check overdue']);
  assert.deepEqual(observe([source],[{...success,run_attempt:2}]).issues,['no successful first attempt']);
  assert.deepEqual(observe([source],[success,{...success,id:8,created_at:ago(2),conclusion:'failure'}]).issues,
    ['latest job unsuccessful']);
  assert.deepEqual(observe([source],[success,{...success,id:9,created_at:ago(50),status:'queued',conclusion:null}]).issues,
    ['stalled job']);
  assert.throws(()=>observe([source],[{...success,head_branch:'different'}]));
});
