import assert from 'node:assert/strict';
import test from 'node:test';
import {eligibleAdmission,admitStorefront,checkAdmissionPressure} from './storefront-admission.mjs';
const slot='2026-12-24T08:53:00.000Z';
const now=Date.parse(slot)+20000;
const sha='c'.repeat(40),chunk='220yihr713_el.js';
const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,GITHUB_RUN_ATTEMPT:'1',
  GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',CATALOGUE_ROTATION_CLAIMED:'true',AUTOMATIC_SLOT:slot,
  CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_VERCEL_ROTATION:sha+':'+chunk,VERDICT_VERCEL_HOME_CHUNK:chunk,
  VERDICT_STOREFRONT_ADMISSION:'igdb-steam-v1:10f15f968af22bb2131bd7d1c166a7c5a86e1e6a4e2065077c055376f1cd37fc'};
const proof={observedAt:slot,state:'qualified-private-proposal',record:{igdb_id:100,slug:'sample',release_status:'released',rawg_id:null}};
const lane={lane:'igdb-storefront',providerId:100,slug:'sample'};
test('only current, verified storefront releases in claimed slots qualify',()=>{
  assert.ok(eligibleAdmission(env,slot,proof,lane,now));
  assert.equal(eligibleAdmission({},slot,proof,lane,now),false);
  for(const change of [{lane:'console'},{providerId:101},{slug:'other'}])
    assert.equal(eligibleAdmission(env,slot,proof,{...lane,...change},now),false);
  assert.equal(eligibleAdmission(env,slot,{...proof,record:{...proof.record,release_status:'upcoming'}},lane,now),false);
  for(const field of Object.keys(env)) assert.throws(()=>eligibleAdmission({...env,[field]:'wrong'},slot,proof,lane,now));
  assert.throws(()=>eligibleAdmission(env,slot,proof,lane,now+86400000));
  assert.throws(()=>eligibleAdmission(env,slot,{...proof,observedAt:'2026-12-23'},lane,now));
});

test('unresolved reservations stop before the rehearsal and pressure checks remain bounded',async()=>{
  const db=row=>({begin:async(mode,fn)=>{
    assert.equal(mode,'read only');
    const tx=async parts=>{
      assert.match(parts[0],/storefront_confirmation.*IS DISTINCT FROM.*storefront_reservation/);
      assert.match(parts[0],/pg_locks/);
      return [row];
    };
    tx.unsafe=sql=>({simple:async()=>assert.match(sql,/200ms.*1400ms.*4500ms/)});
    return fn(tx);
  }});
  for(const resolved of [false,undefined,null])
    await assert.rejects(checkAdmissionPressure(db({safe:true,resolved})),/Unresolved/);
  await assert.rejects(checkAdmissionPressure(db({safe:false,resolved:true})),/pressure/);
  await checkAdmissionPressure(db({safe:true,resolved:true}));
});

test('the scheduled failure log distinguishes pre-write timeouts without exposing input',async t=>{
  const lines=[];
  t.mock.method(console,'error',line=>lines.push(line));
  t.mock.method(Date,'now',()=>now);
  const fail=Object.assign(new Error('private data'),{code:'57014'});
  const db={begin:async()=>{throw fail}};
  const source={nominal_slot:slot,github_run_id:'123'};
  await assert.rejects(admitStorefront(db,'run',source,proof,lane,{...env,GITHUB_RUN_ID:'123'}),fail);
  assert.deepEqual(lines.map(line=>JSON.parse(line)),[
    {outcome:'storefront-admission-stopped',stage:'identity',code:'57014'}
  ]);
});
test('a newer controller needs its own verified storefront checkout, never an enrichment receipt',()=>{
  const controller={...env,GITHUB_SHA:'b'.repeat(40),CATALOGUE_SOURCE_MUTATION_GUARD:'1',
    CATALOGUE_ROTATION_CAPACITY:'full-v2',CATALOGUE_PUBLISHER_ENABLED:'false',
    GITHUB_WORKFLOW_REF:env.GITHUB_REPOSITORY+'/.github/workflows/scheduled-maintenance.yml@refs/heads/main'};
  const checked={...controller,VERIFIED_STOREFRONT_CHECKOUT:sha};
  assert.ok(eligibleAdmission(checked,slot,proof,lane,now));
  for(const change of [{VERIFIED_STOREFRONT_CHECKOUT:undefined,VERIFIED_ENRICHMENT_CHECKOUT:sha},
    {VERIFIED_STOREFRONT_CHECKOUT:controller.GITHUB_SHA},{GITHUB_WORKFLOW_REF:'other'},
    {CATALOGUE_SOURCE_MUTATION_GUARD:''},{CATALOGUE_PUBLISHER_ENABLED:'true'}])
    assert.throws(()=>eligibleAdmission({...checked,...change},slot,proof,lane,now));
  assert.throws(()=>eligibleAdmission({...checked,GITHUB_SHA:sha,VERIFIED_STOREFRONT_CHECKOUT:'bad'},slot,proof,lane,now));
});

test('expansion authorization is bound to the exact queue generation while legacy admission continues',()=>{
  const digest='1'.repeat(64);
  const config={...env,VERDICT_STOREFRONT_ADMISSION:env.VERDICT_STOREFRONT_ADMISSION+':expansion:'+digest};
  assert.ok(eligibleAdmission(config,slot,proof,lane,now));
  assert.ok(eligibleAdmission(config,slot,proof,{...lane,queue:digest},now));
  assert.throws(()=>eligibleAdmission(config,slot,proof,{...lane,queue:'2'.repeat(64)},now),/pins or evidence/);
  assert.throws(()=>eligibleAdmission(env,slot,proof,{...lane,queue:digest},now),/pins or evidence/);
});

test('expanded batches require the pinned generation and never exceed five',async t=>{
  const {admitBatch}=await import('./storefront-admission.mjs');
  const pin='1'.repeat(64);
  const before=process.env.VERDICT_STOREFRONT_ADMISSION;
  process.env.VERDICT_STOREFRONT_ADMISSION=env.VERDICT_STOREFRONT_ADMISSION+':expansion:'+pin;
  t.after(()=>{if(before===undefined)delete process.env.VERDICT_STOREFRONT_ADMISSION;
    else process.env.VERDICT_STOREFRONT_ADMISSION=before;});
  const db={begin:()=>{throw Error('write must not start')}};
  const source={nominal_slot:slot};
  await assert.rejects(admitBatch(db,'run',source,Array(6),{generation:pin,capacity:5}),/slot capacity/);
  await assert.rejects(admitBatch(db,'run',source,[],{generation:'2'.repeat(64)}),/queue changed/);
  await assert.rejects(admitBatch(db,'run',source,Array(3)),/slot capacity/);
  await assert.rejects(admitBatch(db,'run',source,Array(2),{generation:pin,capacity:1}),/slot capacity/);
  await assert.rejects(admitBatch(db,'run',source,[],{generation:pin,capacity:6}),/reservation capacity/);
  await assert.doesNotReject(admitBatch(db,'run',source,[],{generation:pin,capacity:5}));
});

test('repeated admissions share an exact recent origin check within one batch',async()=>{
  const {createAdmissionOriginProbe}=await import('./storefront-admission.mjs');
  let now=1000,calls=0;
  const observe=async ({chunk})=>{
    calls++;
    return {at:now,chunk,detail:true,denied:true};
  };
  const verify=createAdmissionOriginProbe(observe,()=>now);
  await verify('same.js');
  now+=29999;
  await verify('same.js');
  assert.equal(calls,1);
  now+=1;
  await verify('same.js');
  await verify('changed.js');
  assert.equal(calls,3);
  await assert.rejects(createAdmissionOriginProbe(async()=>({at:now}),()=>now)('same.js'),/Invalid origin/);
});
