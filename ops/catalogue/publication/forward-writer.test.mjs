import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {hostedPublicationSchema} from './hosted-publication.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {forwardActivationPlan} from './forward-approval.mjs';
import {forwardJournal,publishForwardRecovery} from './forward-writer.mjs';

const uuid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const sql of hostedPublicationSchema)db.exec(sql);
  const control={prepare(sql){return {bind(...args){
    const statement=db.prepare(sql);
    return {first:()=>statement.get(...args),result:()=>({results:statement.all(...args)})};
  }}},batch(items){db.exec('BEGIN');try{const results=items.map(s=>s.result());db.exec('COMMIT');return results}
    catch(e){db.exec('ROLLBACK');throw e}}};
  const current={workerVersion:uuid(2),generation:digest(2),routingVersion:'cf_'+digest(12)};
  const recovery={workerVersion:uuid(3),generation:digest(3),routingVersion:'cf_'+digest(13)};
  const candidate={active:{workerVersion:uuid(1)},successor:current,scopedWithdrawalRecovery:recovery};
  const id=digest(candidate);
  db.prepare('INSERT INTO hosted_publication_candidate VALUES(1,?,?,?)').run(id,JSON.stringify(candidate),'fixture');
  const claim={claim_utc:new Date(1).toISOString(),accepted_utc:new Date(10).toISOString(),receipt:JSON.stringify(current)};
  db.prepare('INSERT INTO hosted_publication_transition VALUES(?,?,?,?,?,?)').run(uuid(1),uuid(2),id,...Object.values(claim));
  const review={kind:'withdrawal-forward-recovery-review-v1',claim:digest(claim),candidateId:id,routePin:digest(4),
    denials:digest(5),documentGeneration:digest(6),checkedAt:50,until:200000,current,recovery};
  const approval=forwardActivationPlan(review,{catalogueDeployment:uuid(8),gatewayDeployment:uuid(9),from:80,until:180000});
  const state={now:100,holds:0};
  const hold=({batchSha256,writes})=>{state.holds++;return {batchSha256,rows:writes,deadline:160000}};
  const inputs={control,hold,clock:()=>state.now,approval,approvalPin:digest(approval),review};
  return {db,claim,state,inputs};
}
test('forward approval is journaled separately and cannot be consumed twice',async t=>{
  const {db,inputs,claim,state}=fixture(t);
  const journal=await forwardJournal(inputs);
  await assert.rejects(journal.accept());
  await assert.rejects(forwardJournal(inputs));
  await journal.activation();
  await assert.rejects(journal.activation());
  await assert.rejects(journal.accept());
  await journal.gateway();
  await assert.rejects(journal.gateway());
  const ack=await journal.accept();
  assert.deepEqual(ack,{...inputs.review.recovery,outcome:'accepted',forwardApproval:inputs.approvalPin});
  await assert.rejects(journal.accept());
  await assert.rejects(forwardJournal(inputs));
  assert.equal(state.holds,1);
  assert.deepEqual({...db.prepare('SELECT claim_utc,accepted_utc,receipt FROM hosted_publication_transition WHERE predecessor=?').get(uuid(1))},claim);
  const events=db.prepare('SELECT event,proof FROM hosted_publication_transition_event ORDER BY event').all();
  assert.deepEqual(events.map(e=>e.event),['activation-intent','claimed','promotion-intent']);
  assert.deepEqual(JSON.parse(events[2].proof),{forwardApproval:inputs.approvalPin});
});
test('drift, expiry, missing budget and lost response do not allow another activation',async t=>{
  for(const change of [
    f=>f.state.now=160000,
    f=>f.db.exec("UPDATE hosted_publication_candidate SET candidate_sha256='moved'"),
    f=>f.db.exec("UPDATE hosted_publication_transition_event SET proof='{}'"),
    f=>f.db.exec("UPDATE hosted_publication_transition SET receipt='{}' WHERE accepted_utc IS NOT NULL"),
    f=>f.inputs.approval.until=181
  ]){
    const f=fixture(t),j=await forwardJournal(f.inputs);
    change(f);
    await assert.rejects(j.activation());
    await assert.rejects(forwardJournal(f.inputs));
  }
  const f=fixture(t);
  await assert.rejects(forwardJournal({...f.inputs,hold:async()=>null}));
  await assert.rejects(forwardJournal({...f.inputs,approvalPin:digest(99)}));
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM hosted_publication_transition').get().n,1);
  await assert.rejects(publishForwardRecovery(f.inputs));
});

test('two concurrent approvals can consume only one claim and one gateway intent',async t=>{
  const {inputs,db}=fixture(t);
  const attempts=await Promise.allSettled([forwardJournal(inputs),forwardJournal(inputs)]);
  const granted=attempts.filter(result=>result.status==='fulfilled');
  assert.equal(granted.length,1);
  const journal=granted[0].value;
  await journal.activation();
  const switches=await Promise.allSettled([journal.gateway(),journal.gateway()]);
  assert.equal(switches.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hosted_publication_transition_event').get().n,3);
});

test('lost proof response keeps the metered claim fenced and never reissues the gateway permit',async t=>{
  const {inputs,db}=fixture(t);
  const prepare=inputs.control.prepare;
  inputs.control.prepare=(sql,...rest)=>{
    const statement=prepare(sql,...rest);
    if(!sql.startsWith('UPDATE hosted_publication_transition_event') || !sql.includes("event='activation-intent'"))
      return statement;
    return {bind:(...args)=>({first:()=>{
      statement.bind(...args).first();
      throw Error('Lost receipt');
    }})};
  };
  const journal=await forwardJournal(inputs);
  await journal.activation();
  await assert.rejects(journal.gateway(),/Lost receipt/);
  inputs.control.prepare=prepare;
  await assert.rejects(journal.gateway());
  await assert.rejects(journal.accept());
  await assert.rejects(forwardJournal(inputs));
  assert.equal(db.prepare('SELECT accepted_utc FROM hosted_publication_transition WHERE predecessor=?').get(uuid(2)).accepted_utc,null);
});

test('short-lived hold leaves the accepted predecessor untouched',async t=>{
  const {inputs,db}=fixture(t);
  inputs.hold=({batchSha256,writes})=>({batchSha256,rows:writes,deadline:90100});
  await assert.rejects(forwardJournal(inputs));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hosted_publication_transition').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hosted_publication_transition_event').get().n,0);
});
