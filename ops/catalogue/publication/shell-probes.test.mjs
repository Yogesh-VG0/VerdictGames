import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {shellProbes} from '../edge/shell-probes.mjs';
import {admissionSchema,acceptanceAdmissionSchema,reserveLane,reserveProjectionAcceptance} from '../edge/read-admission.mjs';

const generation='a'.repeat(64);
function fixture(t) {
  const now=86400000;
  t.mock.method(Date,'now',()=>now);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(admissionSchema+';'+acceptanceAdmissionSchema);
  const sql={exec:(query,...args)=>({toArray:()=>db.prepare(query).all(...args)})};
  const authority={reserve:(lane,start)=>reserveLane(sql,lane,start),
    close:()=>db.exec('UPDATE admission SET closed=1')};
  const state={rows:2,visible:true,calls:0};
  const visibility={prepare:()=>({bind:()=>({async all(){
    state.calls++;
    await state.wait;
    if(state.fail)throw Error('lost');
    return {success:true,results:state.visible?[{permitted:1}]:[],meta:{rows_read:state.rows}};
  }})})};
  const create=(exact=false)=>shellProbes(authority,sql,visibility,exact);
  return {state,probe:create(),create,sql,now,authority,held:()=>db.prepare('SELECT held FROM admission').get().held};
}

test('fresh reads preserve withdrawals, closure and the full protected reserve',async t=>{
  const {state,probe,sql,now,held}=fixture(t);
  for(let i=0;i<4308;i++)assert.equal(await probe(generation,now),true);
  assert.equal(await probe(generation,now),false);
  assert.equal(state.calls,4308);
  assert.equal(held(),1077*32);
  for(let i=0;i<6;i++)assert.equal(reserveProjectionAcceptance(sql,String(i).repeat(64),generation,now),true);
  assert.equal(held(),36000);
});

test('ambiguous reads, eviction, generation change and withdrawal burn leftovers',async t=>{
  const {state,probe,create,now,held}=fixture(t);
  assert.ok(await probe(generation,now));
  state.visible=false;
  assert.equal(await probe(generation,now),false);
  state.visible=true;
  assert.ok(await probe(generation,now));
  state.fail=true;
  assert.equal(await probe(generation,now),false);
  state.fail=false;
  assert.ok(await probe(generation,now));
  assert.ok(await probe('b'.repeat(64),now));
  assert.ok(await create()(generation,now));
  assert.equal(held(),160);
});

test('overlapping checks cannot spend the same rows or return after closure',async t=>{
  const {state,probe,now,held,authority}=fixture(t);
  assert.ok(await probe(generation,now));
  const {promise,resolve}=Promise.withResolvers();
  state.wait=promise;
  const a=probe(generation,now),b=probe(generation,now);
  assert.equal(held(),64);
  authority.close();
  resolve();
  assert.deepEqual(await Promise.all([a,b]),[false,false]);
  assert.equal(await probe(generation,now),false);
});

test('actual metering, missing telemetry and day boundaries fail closed',async t=>{
  const {state,probe,now,held}=fixture(t);
  state.rows=21;
  assert.ok(await probe(generation,now));
  state.rows=10;
  assert.ok(await probe(generation,now));
  state.rows=undefined;
  assert.equal(await probe(generation,now),false);
  assert.equal(held(),64);
  state.rows=2;
  assert.equal(await probe(generation,now),false);
  Date.now.mock.mockImplementation(()=>2*now);
  assert.equal(await probe(generation,now),false);
  assert.ok(await probe(generation,2*now));
});

test('two-row accounting preserves headroom and all six protected acceptances',async t=>{
  const {state,create,sql,now,held}=fixture(t);
  const probe=create(true);
  for(let i=0;i<1077*13;i++)assert.ok(await probe(generation,now));
  assert.equal(await probe(generation,now),false);
  assert.equal(state.calls,1077*13);
  assert.equal(held(),1077*32);
  for(let i=0;i<6;i++)assert.equal(reserveProjectionAcceptance(sql,String(i).repeat(64),generation,now),true);
  assert.equal(held(),36000);
});

test('exact mode spends fresh reads and burns spare on withdrawal, ambiguous metering and changed costs',async t=>{
  const {state,create,now,held}=fixture(t);
  const probe=create(true);
  assert.ok(await probe(generation,now));
  state.visible=false;
  assert.equal(await probe(generation,now),false);
  state.visible=true;
  state.rows=3;
  for(let i=0;i<4;i++)assert.ok(await probe(generation,now));
  assert.equal(held(),64);
  state.rows=2;
  for(let i=0;i<12;i++)assert.ok(await probe(generation,now));
  assert.equal(held(),96);
  state.rows=9;
  assert.equal(await probe(generation,now),false);
  state.rows=2;
  assert.equal(await probe(generation,now),false);
  assert.equal(state.calls,19);
});

test('overlapping batches retain distinct holds without caching any permission',async t=>{
  const {state,create,now,held}=fixture(t);
  const probe=create(true);
  const wave=()=>Promise.all(Array.from({length:12},()=>probe(generation,now)));
  for(let i=0;i<13;i++)assert.ok((await wave()).every(Boolean));
  assert.equal(state.calls,156);
  assert.equal(held(),384);
  assert.ok((await wave()).every(Boolean));
  assert.equal(held(),768);
  state.visible=false;
  assert.equal(await probe(generation,now),false);
  state.visible=true;
  assert.ok(await probe(generation,now));
  assert.equal(held(),800);
});

test('a pending read cannot resurrect another generation or grow the pool beyond 16',async t=>{
  const {state,create,now,held}=fixture(t);
  const probe=create(true);
  const {promise,resolve}=Promise.withResolvers();
  state.wait=promise;
  const old=probe(generation,now);
  const next='b'.repeat(64);
  const wave=()=>Promise.all(Array.from({length:17},()=>probe(next,now)));
  const pending=wave();
  resolve();
  assert.equal(await old,false);
  assert.ok((await pending).every(Boolean));
  assert.equal(held(),18*32);
  assert.ok((await wave()).every(Boolean));
  assert.equal(held(),19*32);
});

test('paired rollback must match an exact unexpired pin and recheck visibility under the same durable quota',async t=>{
  const {admissionGeneration}=await import('../edge/shell-probes.mjs');
  const {state,probe,now,held}=fixture(t);
  const recovery='b'.repeat(64);
  const env={READ_ADMISSION_GENERATION:generation,PUBLIC_CATALOGUE_GENERATION:generation};
  assert.equal(admissionGeneration(env,recovery),false);
  env.ADMISSION_RECOVERY_GENERATION=recovery;
  assert.equal(admissionGeneration(env,generation),false);
  env.ADMISSION_PAIR_EXPIRES='1797652800000';
  assert.ok(admissionGeneration(env,generation));
  assert.ok(admissionGeneration(env,recovery));
  assert.equal(admissionGeneration(env,'c'.repeat(64)),false);
  assert.equal(admissionGeneration(env,recovery,Number(env.ADMISSION_PAIR_EXPIRES)),false);
  assert.equal(admissionGeneration({...env,READ_ADMISSION_GENERATION:recovery},recovery),false);
  assert.ok(await probe(generation,now));
  state.visible=false;
  assert.equal(await probe(recovery,now),false);
  state.visible=true;
  assert.ok(await probe(recovery,now));
  assert.equal(held(),96);
  assert.equal(state.calls,3);
});

const previous='c'.repeat(64);
const recovery='b'.repeat(64);
const overlap={
  PUBLIC_CATALOGUE_GENERATION:generation,READ_ADMISSION_GENERATION:generation,
  ADMISSION_RECOVERY_GENERATION:recovery,ADMISSION_PAIR_EXPIRES:'1797652800000',
  ADMISSION_PREVIOUS_GENERATION:previous,ADMISSION_PREVIOUS_EXPIRES:'1797649200000',
  SHELL_GROUP_VISIBILITY:'1',SHELL_METERED_PROBES:'1'
};

test('only a distinct previous pin can overlap and it closes at its own exclusive deadline',async()=>{
  const {admissionGeneration}=await import('../edge/shell-probes.mjs');
  const until=Number(overlap.ADMISSION_PREVIOUS_EXPIRES);
  assert.ok(admissionGeneration(overlap,previous,until-1));
  assert.equal(admissionGeneration(overlap,previous,until),false);
  for(const pin of [generation,recovery])assert.ok(admissionGeneration(overlap,pin,until));
  for(const patch of [{ADMISSION_PREVIOUS_GENERATION:generation},{ADMISSION_PREVIOUS_GENERATION:recovery},
    {ADMISSION_PREVIOUS_GENERATION:undefined},{ADMISSION_PREVIOUS_EXPIRES:undefined},
    {ADMISSION_PREVIOUS_EXPIRES:until},{ADMISSION_PREVIOUS_EXPIRES:'1'},
    {ADMISSION_PREVIOUS_EXPIRES:overlap.ADMISSION_PAIR_EXPIRES},
    {ADMISSION_PREVIOUS_EXPIRES:'9999999999999'},{ADMISSION_PAIR_EXPIRES:undefined,ADMISSION_RECOVERY_GENERATION:undefined}]){
    for(const pin of [generation,recovery,previous])assert.equal(admissionGeneration({...overlap,...patch},pin,until-1),false);
  }
});

test('concurrent previous, live and recovery RPCs isolate visibility batches and debit one durable meter',async t=>{
  const {registerHooks}=await import('node:module');
  const hooks=registerHooks({resolve(specifier,context,next){
    if(specifier!=='cloudflare:workers')return next(specifier,context);
    return {shortCircuit:true,url:'data:text/javascript,export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}'};
  }});
  t.after(()=>hooks.deregister());
  const {CatalogueReadAdmission}=await import('../edge/shell-admission.mjs');
  const {now,sql,held}=fixture(t);
  const calls=[];
  let active=previous;
  let pause;
  const visibility={prepare:()=>({bind:(pin,certificate)=>({async all(){
    calls.push([pin,certificate]);
    if(pause){pause.started.resolve();await pause.release.promise}
    return {success:true,results:pin===active&&certificate===pin?[{permitted:1}]:[],meta:{rows_read:2}};
  }})})};
  const admission=new CatalogueReadAdmission({id:{name:'catalogue-r4-projection'},storage:{sql}},
    {...overlap,VISIBILITY:visibility});
  const probe=pin=>admission.confirmShell(pin,now);
  assert.deepEqual(await Promise.all([previous,generation,previous,recovery,generation].map(probe)),
    [true,false,true,false,false]);
  assert.deepEqual(calls.map(([pin])=>pin).sort(),[previous,generation,recovery].sort());
  assert.equal(held(),96);
  active=generation;
  assert.deepEqual(await Promise.all([previous,generation,recovery].map(probe)),[false,true,false]);
  assert.equal(held(),160);
  active=previous;
  pause={started:Promise.withResolvers(),release:Promise.withResolvers()};
  const pending=probe(previous);
  await pause.started.promise;
  Date.now.mock.mockImplementation(()=>Number(overlap.ADMISSION_PREVIOUS_EXPIRES));
  pause.release.resolve();
  assert.equal(await pending,false);
});
