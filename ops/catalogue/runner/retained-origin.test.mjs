import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedOriginInput,compareOriginReadback,qualifyOrigin,originalVersion} from './retained-origin.mjs';

const env={GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_RUN_ID:'42',GITHUB_SHA:'a'.repeat(40),GITHUB_EVENT_NAME:'schedule',SERVICE_RUN:'true',
  SERVICE_POLICY:'isolated-v1',RETAINED_ORIGIN:'paired-v1',SOURCE_SCHEDULE:'enabled',RUN_PRIVATE:'true',REHEARSAL_SERIES:'private-v1'};
const generation='f'.repeat(64),expires=21600000,projection='a'.repeat(64);
const shared={generation,expires,capturedAt:0,run:'42',commit:env.GITHUB_SHA,current:'e'.repeat(64)};
const primary={...shared,wrapper:'b'.repeat(64),catalogue:'c'.repeat(64),previous:null,files:11500,
  active:false,id:'1'.repeat(36),status:'verified-private-upload',verifiedAt:10,closedVersion:'683e0161-ae45-4c1c-a01d-d1a633ac833b'};
const origin={...primary,id:'2'.repeat(36),files:93,verifiedAt:20,closedVersion:originalVersion};
const freshness={...shared,upload:primary.id,retainedUpload:origin.id,started:30,checked:4000,projection,queries:90,bytes:53000};
const service={...shared,id:'3'.repeat(36),projection};
const delivery={generation,expires,capturedAt:0,active:false,client:{current:shared.current,previous:null,files:91}};
const documents=[{path:'/game/portal-2',length:1234},{path:'/developers/wooden-crow',length:2345}];
const browser={generation,digest:'d'.repeat(64),bytes:123456,files:91,history:{current:204,session:409,prior:409,offline:503},
  hydration:{generation,results:documents.map(({path},i)=>({path,width:i?390:1366,control:i?'search':'login',files:11}))}};
const receipt={...shared,id:primary.id,candidate:service.id,serving:true,public:false,restored:null,binding:generation,
  documents,browser,freshness};
const input={primary,origin,freshness,service,receipt,delivery};
test('inventory staging requires the entire primary file set and explicit scope',()=>{
  const opted={...env,RETAINED_PACKS:'inventory-v1'};
  const full={...input,origin:{...origin,files:primary.files},
    delivery:{...delivery,worker:{files:primary.files-delivery.client.files}}};
  assert.equal(verifiedOriginInput(opted,full,5000).upload,origin.id);
  assert.throws(()=>verifiedOriginInput(env,full,5000));
  assert.throws(()=>verifiedOriginInput(opted,{...full,origin},5000));
  assert.throws(()=>verifiedOriginInput({...env,RETAINED_PACKS:'typo'},input,5000));
});
test('a separate bounded upload needs a matching sealed service after joint readback',()=>{
  assert.equal(verifiedOriginInput(env,input,5000).upload,origin.id);
  for(const key of Object.keys(env))assert.throws(()=>verifiedOriginInput({...env,[key]:'wrong'},input,5000));
  for(const [part,key] of [['receipt','serving'],['receipt','candidate'],['receipt','freshness'],['service','id'],
      ['service','projection'],['delivery','active'],['delivery','generation'],['primary','wrapper'],['origin','catalogue'],
      ['origin','files'],['freshness','retainedUpload']]){
    assert.throws(()=>verifiedOriginInput(env,{...input,[part]:{...input[part],[key]:null}},5000));
  }
  assert.throws(()=>verifiedOriginInput(env,input,120030));
});
test('independent origin must match both documents, history and exact browser bytes',()=>{
  const result={binding:generation,browser,rows:documents.map(r=>({...r,generation,expires}))};
  compareOriginReadback(input,result);
  for(const diff of [{rows:result.rows.slice(1)},{binding:'stale'},...Object.keys(browser).map(k=>({browser:{...browser,[k]:null}}))])
    assert.throws(()=>compareOriginReadback(input,{...result,...diff}));
});
test('origin restores ambiguous updates or failed checks and never overwrites competing traffic',async()=>{
  const candidate='4'.repeat(36);
  for(const scenario of ['success','timeout','readback','drift','expired','stale']){
    let current=originalVersion,checks=0;
    const writes=[];
    const run=qualifyOrigin({candidate,base:originalVersion,active:async()=>current,
      confirm:async()=>{checks++;if(scenario==='stale'||(checks===2&&scenario==='expired'))throw Error()},
      deploy:async id=>{writes.push(id);current=id;if(id===candidate&&scenario==='timeout')throw Error()},
      readback:async()=>{if(scenario==='drift')current='other';if(scenario==='readback')throw Error()}});
    if(scenario==='success')await run;
    else await assert.rejects(run);
    assert.deepEqual(writes,scenario==='stale'?[]:['success','drift'].includes(scenario)?[candidate]:[candidate,originalVersion]);
  }
});
test('only an acknowledged version with matching live graph can be the next rollback target',async()=>{
  const {originBase}=await import('./retained-origin.mjs');
  const id='6'.repeat(36),now=Date.parse('2026-12-29T08:00:00Z');
  const proof={...primary,expires:now+21500000};
  const versions=[{version_id:id,percentage:100}];
  const active={id,annotations:{'workers/tag':'origin-check-36'},env:{LEDGER:{service:'verdictgames-withdrawal-ledger-rehearsal'},
    ASSETS:{type:'assets'},CATALOGUE_TRIAL_ACCESS:{type:'secret_text'}}};
  const run={id:36,head_repository:{full_name:env.GITHUB_REPOSITORY},head_branch:'main',path:'.github/workflows/catalogue-source.yml',
    workflow_id:472136651,status:'completed',conclusion:'success',run_attempt:1};
  const item={name:'origin-qualified-v1-'+id+'-'+primary.current+'-'+(now+90000),workflow_run:{id:36},
    expired:false,size_in_bytes:512,expires_at:'2026-12-30T00:00:00Z'};
  const read=(diff={},change={},next=proof)=>originBase(versions,async()=>active,async key=>key==='36'?{...run,...diff}:
    {artifacts:[{...item,...change}],total_count:1},next,now);
  assert.equal(await read(),id);
  for(const diff of [{head_branch:'preview'},{id:35},{conclusion:'failure'},{run_attempt:2},{workflow_id:1}])
    await assert.rejects(read(diff));
  for(const change of [{expired:true},{name:item.name.replace(id,'7'.repeat(36))},{workflow_run:{id:37}}])
    await assert.rejects(read({},change));
  await assert.rejects(read({},{},{...proof,current:'x'}));
  assert.equal(await read({},{},{...proof,current:'x',previous:proof.current}),id);
  assert.equal(await read({},{name:item.name.slice(0,-13)+(now-1)},{...proof,current:'x'}),id);
  active.annotations['workers/message']='Inactive origin verification';
  const lost={created_at:new Date(now-25000000).toISOString(),updated_at:new Date(now-21600001).toISOString()};
  for(const conclusion of ['success','failure','cancelled','timed_out']){
    assert.equal(await read({...lost,conclusion},{expired:true}),id);
    await assert.rejects(read({...lost,conclusion,updated_at:new Date(now-21600000).toISOString()},{expired:true}));
  }
  await assert.rejects(read({...lost,status:'in_progress'},{expired:true}));
  await assert.rejects(read({...lost,head_branch:'different'},{expired:true}));
  active.annotations['workers/message']='different';
  await assert.rejects(read(lost,{expired:true}));
});
