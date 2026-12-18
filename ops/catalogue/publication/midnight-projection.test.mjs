import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {midnightProbe,closeMidnight} from '../edge/midnight-projection.mjs';
import {admissionSchema,acceptanceAdmissionSchema,reserveLane,reserveProjectionAcceptance,
  readWindow,shellWindow} from '../edge/read-admission.mjs';

const generation='a'.repeat(64),start=86400000,next=2*start,boundary=next-120000;
function fixture(t){
 const state={now:start,visible:true,rows:2,calls:0};
 t.mock.method(Date,'now',()=>state.now);
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(admissionSchema+';'+acceptanceAdmissionSchema);
 const storage={sql:{exec(q,...args){
  const rows=db.prepare(q).all(...args);
  if(state.interrupt&&q.startsWith('UPDATE admission SET day='))throw Error('interrupted');
  return {toArray:()=>rows};
 }},transactionSync(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const ok=fn();db.exec('COMMIT');return ok}catch(e){db.exec('ROLLBACK');throw e}
 }};
 const visibility={prepare:()=>({bind:(...values)=>({async all(){
  state.calls++;assert.deepEqual(values,[generation,generation]);
  await state.wait;
  if(state.fail)throw Error('ambiguous read');
  return {success:true,results:state.visible?[{permitted:1}]:[],meta:{rows_read:state.rows}};
 }})})};
 const probe=()=>midnightProbe(storage,visibility,generation,start);
 const admission=()=>db.prepare('SELECT * FROM admission').get();
 const audit=()=>db.prepare('SELECT * FROM midnight_projection').get();
 const reserve=()=>reserveLane(storage.sql,'projection',shellWindow(Date.now()).start).ok;
 const book=(day)=>{for(let i=0;i<6;i++)assert.equal(reserveProjectionAcceptance(storage.sql,String(i).repeat(64),generation,day),true)};
 return {state,probe,admission,audit,reserve,book,sql:storage.sql};
}
test('dual-day debit holds across rollover with all six next-day acceptance slots untouched',async t=>{
 const {state,probe,admission,audit,reserve,book}=fixture(t);
 assert(reserve());state.now=boundary;
 assert.equal(readWindow(Date.now()),null);assert(!reserve());
 for(let i=0;i<128;i++)assert(await probe());
 assert(!await probe());assert.equal(state.calls,128);
 assert.equal(audit().priorHeld,33*32);assert.equal(audit().spent,1024);
 assert.equal(admission().held,1024);assert.equal(admission().day,next);
 state.now=next;
 assert(!await probe());
 for(let i=0;i<1077-32;i++)assert(reserve());
 assert(!reserve());book(next);assert.equal(admission().held,36000);
});
test('closing day limits include unspent acceptance reserve and old permits',async t=>{
 const {state,probe,reserve,audit}=fixture(t);
 for(let i=0;i<1076;i++)assert(reserve());
 state.now=boundary;
 for(let i=0;i<4;i++)assert(await probe());
 assert(!await probe());assert.equal(audit().blocks,1);assert.equal(audit().priorPermits,1077);
});
test('quota exhausted or closed must never advance early',async t=>{
 const {state,probe,admission,reserve,book}=fixture(t);
 book(start);while(reserve()){}
 state.now=boundary;
 assert(!await probe());assert.equal(admission().day,start);assert.equal(state.calls,0);
});
test('unknown and failed reads burn credit, withdrawals never reuse results',async t=>{
 const {state,probe,audit,reserve}=fixture(t);
 assert(reserve());state.now=boundary;assert(await probe());
 state.visible=false;assert(!await probe());
 state.fail=true;assert(!await probe());
 state.fail=false;state.visible=true;assert(await probe());
 assert.equal(state.calls,4);assert.equal(audit().spent,32);
});
test('missing telemetry closes the prepaid day',async t=>{
 const {state,probe,admission,reserve}=fixture(t);
 assert(reserve());state.now=boundary;state.rows=undefined;
 assert(!await probe());assert.equal(admission().closed,1);state.now=next;assert(!reserve());
});
test('concurrent close and stale responses cannot serve',async t=>{
 const {state,probe,reserve,sql}=fixture(t);
 assert(reserve());state.now=boundary;
 const {promise,resolve}=Promise.withResolvers();state.wait=promise;
 const a=probe(),b=probe();closeMidnight(sql,start);resolve();
 assert.deepEqual(await Promise.all([a,b]),[false,false]);
 assert(!await probe());assert.equal(state.calls,2);
});
test('midnight completion is rejected, tomorrow charged before first request',async t=>{
 const {state,probe,reserve,admission}=fixture(t);
 assert(reserve());state.now=next-1;
 const {promise,resolve}=Promise.withResolvers();state.wait=promise;
 const a=probe();state.now=next;assert(reserve());resolve();
 assert(!await a);assert.equal(admission().held,1056);
});
test('interruption rolls back both days and no read escapes',async t=>{
 const {state,probe,reserve,admission}=fixture(t);
 assert(!await probe());assert(reserve());state.now=boundary;state.interrupt=true;
 await assert.rejects(probe(),/interrupted/);assert.equal(admission().day,start);
 assert.equal(admission().held,32);assert.equal(state.calls,0);
 state.interrupt=false;assert(await probe());
});
