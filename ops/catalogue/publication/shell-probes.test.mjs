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
