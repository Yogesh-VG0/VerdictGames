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
