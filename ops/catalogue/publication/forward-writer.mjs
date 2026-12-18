import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {forwardActivationPlan} from './forward-approval.mjs';
import {transitionJournal} from './publication-transition-journal.mjs';
import {verifyForwardActivation,verifyForwardGateway} from './forward-activation.mjs';
import {inspectForwardFence} from './forward-recovery.mjs';
import {withdrawalRoute} from './cloudflare-transition.mjs';
import {inspectStagedGateway,verifyCloudflareRouting} from './cloudflare-routing.mjs';
import {activatePlannedCatalogue} from './plan-catalogue-generation.mjs';
import {publicationCanaries,verifyPublicationSource,verifyStagedWorker} from './hosted-publication-adapters.mjs';
import {matchesCertificate,verifyPublicationSourceSettlement} from './hosted-publication.mjs';
import {createWithdrawalLedger} from '../database/withdrawal-ledger.mjs';
import {verifyBridgePredecessor} from './verified-bridge-predecessor.mjs';

const check=ok=>assert.ok(ok,'Forward publication halted. Reconcile the exact claim before any further action.');

// Internal journal for a second hop. The primary claim and its receipt stay immutable.
// No interrupted write, including a lost acknowledgement, is replayable here.
export async function forwardJournal({control,hold,clock=Date.now,approval,approvalPin,review}){
  // A permit too close to expiry is unusable. Keep the reservation charged,
  // but never create an interrupted claim just to discover this on the first POST.
  const journal=transitionJournal(control,async request=>{
    const result=await hold(request);
    return result && clock()+90000<Math.min(approval.until,result.deadline) ? result : null;
  },clock);
  const previous=review.current.workerVersion,target=review.recovery.workerVersion,id=review.candidateId;
  const proof=JSON.stringify({forwardApproval:approvalPin});
  let budget, sent=false;
  function permit(){
    const now=clock();
    check(digest(approval)===approvalPin && isDeepStrictEqual(approval,forwardActivationPlan(review,approval)) &&
      now>=approval.from && now<approval.until && (!budget || now<budget.deadline));
    return now;
  }
  async function fence(){
    const row=await control.prepare(`SELECT h.claim_utc,h.accepted_utc,h.receipt FROM hosted_publication_transition h
      JOIN hosted_publication_candidate q ON q.slot=1 AND q.candidate_sha256=h.candidate_sha256
      WHERE h.target=? AND h.candidate_sha256=? AND h.accepted_utc IS NOT NULL
        AND h.predecessor=json_extract(q.body,'$.active.workerVersion')
        AND json_extract(q.body,'$.successor.workerVersion')=?
        AND json_extract(q.body,'$.scopedWithdrawalRecovery.workerVersion')=?`,128).bind(previous,id,previous,target).first();
    check(row && digest(row)===review.claim);
    permit();
  }
  await fence();
  check(permit()+90000<approval.until);
  check(!await journal.read(previous));
  permit();
  // Two inserts, two intents, one proof, certificate CAS and acceptance, plus headroom.
  budget=await journal.claim(previous,target,id,12,null);
  check(budget);
  async function state(intent,activation){
    await fence();
    const h=await journal.read(previous);
    check(h?.claim_utc===budget.claimAt && h.candidate_sha256===id && h.target===target &&
      h.managed && !h.recovered && !h.rollback_intent && !h.accepted_utc &&
      Boolean(h.intent)===intent && Boolean(h.activation_intent)===activation);
    if(intent){
      const p=await control.prepare(`SELECT proof FROM hosted_publication_transition_event
        WHERE predecessor=? AND claim_utc=? AND event='promotion-intent' AND candidate_sha256=? AND target=?`,8)
        .bind(previous,budget.claimAt,id,target).first();
      check(p?.proof===proof);
    }
    permit();
  }
  await state(false,false);
  await journal.intent(previous,budget);
  permit();
  const saved=await control.prepare(`UPDATE hosted_publication_transition_event SET proof=?
    WHERE predecessor=? AND claim_utc=? AND event='promotion-intent' AND candidate_sha256=? AND target=?
    AND proof IS NULL RETURNING proof`,8).bind(proof,previous,budget.claimAt,id,target).first();
  check(saved?.proof===proof);
  await state(true,false);
  return {
    permit,
    claimAt:Date.parse(budget.claimAt),
    requireTime:ms=>check(permit()+ms<Math.min(approval.until,budget.deadline)),
    async gateway(){
      await state(true,true);
      check(permit()+8000<Math.min(budget.deadline,approval.until));
      const saved=await control.prepare(`UPDATE hosted_publication_transition_event SET proof=?
        WHERE predecessor=? AND claim_utc=? AND event='activation-intent' AND candidate_sha256=? AND target=?
        AND proof IS NULL AND EXISTS(SELECT 1 FROM hosted_publication_transition WHERE predecessor=?
        AND claim_utc=? AND accepted_utc IS NULL) RETURNING proof`,8)
        .bind(proof,previous,budget.claimAt,id,target,previous,budget.claimAt).first();
      check(saved?.proof===proof);
      sent=true;
      await state(true,true);
      check(permit()+8000<Math.min(budget.deadline,approval.until));
    },
    async activation(){
      await state(true,false);
      await journal.intent(previous,budget,'activation-intent');
      await state(true,true);
    },
    verify:()=>state(true,true),
    async accept(){
      check(sent);
      await state(true,true);
      check((await control.prepare(`SELECT proof FROM hosted_publication_transition_event WHERE predecessor=?
        AND claim_utc=? AND event='activation-intent' AND candidate_sha256=? AND target=?`,8)
        .bind(previous,budget.claimAt,id,target).first())?.proof===proof);
      permit();
      const ack={...review.recovery,outcome:'accepted',forwardApproval:approvalPin};
      await journal.accept(previous,target,id,budget.claimAt,ack,budget);
      const row=await journal.read(previous);
      check(row?.accepted_utc && row.claim_utc===budget.claimAt && isDeepStrictEqual(JSON.parse(row.receipt),ack));
      return ack;
    }
  };
}

// Protected operator entry only. No scheduler or public route. Critical readbacks
// must succeed against the new live endpoint before accepting the new head.
export async function publishForwardRecovery(inputs){
  const {approval,approvalPin,review,config,routePin,control,cloud,readToken,send=fetch,
    clock=Date.now,writeToken}=inputs;
  check(typeof writeToken==='string' && /^[A-Za-z0-9_-]{20,}$/.test(writeToken));
  const {opened}=await inspectForwardFence(inputs);
  const {candidate:c}=opened, recovery=c.scopedWithdrawalRecovery;
  const route=r=>withdrawalRoute(config,opened,routePin,r,clock());
  const primary=route(c.successor),next=route(recovery);
  const verifyGateway=()=>verifyForwardGateway({...inputs,opened});
  const manifest={...c.plan.manifest,withdrawalRecoveryOf:c.successor.generation};
  check(digest(manifest)===recovery.generation);
  await inspectStagedGateway(next.config,primary.config,readToken,send,approval.until);
  await verifyForwardActivation(inputs);
  const auth=await verifyGateway();
  // Validate the canary origins and shape before claiming anything.
  publicationCanaries(next.config,{routingVersion:next.pins.routingVersion,origin:'https://verdict.games'},c.canaries,send);
  const journal=await forwardJournal(inputs);
  const ledger=createWithdrawalLedger(control);
  async function verify(current,certificate){
    const [visibility,version,latest,live]=await Promise.all([ledger.publicationState(),cloud.readDeployment(),
      cloud.readLatestVersion(),cloud.readLedger()]);
    check(visibility.pending===0 && visibility.epoch===recovery.epoch &&
      digest(visibility.denied)===digest([...c.denied].sort()) && version===current.workerVersion &&
      latest===recovery.workerVersion && matchesCertificate(live,certificate));
    journal.permit();
  }
  check(auth===await verifyGateway());
  const original=await cloud.readDeploymentHistory();
  check(original[0]?.id===approval.catalogueDeployment && original[0].version===c.successor.workerVersion);
  await verify(c.successor,c.successor);
  journal.requireTime(75000);
  await cloud.promote(recovery.workerVersion,'generation');
  await verify(recovery,c.successor);
  const promoted=await cloud.readDeploymentHistory();
  check(promoted.length===3 && isDeepStrictEqual(promoted.slice(1),original.slice(0,2)) &&
    promoted[0].version===recovery.workerVersion && promoted[0].createdAt>=journal.claimAt &&
    promoted[0].createdAt<=journal.permit() && promoted[0].operation==='Promote the certified catalogue generation' &&
    new Set(promoted.map(row=>row.id)).size===3);
  await verifyPublicationSource(c,inputs.sql,control,clock);
  await verifyPublicationSourceSettlement(control,c);
  await verifyStagedWorker(cloud,recovery,config,clock);
  await verify(recovery,c.successor);
  journal.requireTime(45000);
  await journal.activation();
  await activatePlannedCatalogue(ledger,{manifest,generation:recovery.generation,
    manifestSha256:recovery.generation,expectedActive:c.successor.generation},journal.permit());
  await verify(recovery,recovery);
  check(auth===await verifyGateway());
  await inspectStagedGateway(next.config,primary.config,readToken,send,approval.until);
  check(isDeepStrictEqual(promoted,await cloud.readDeploymentHistory()));
  await verify(recovery,recovery);
  const gateway=next.config.cloudflareRouting.workers.GATEWAY;
  const url='https://api.cloudflare.com/client/v4/accounts/'+config.accountId+'/workers/scripts/'+gateway.name+'/deployments';
  const message='Verdict Games forward '+approvalPin;
  journal.requireTime(30000);
  await journal.gateway();
  const response=await send(url,{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Bearer '+writeToken,'Content-Type':'application/json',Accept:'application/json'},
    body:JSON.stringify({strategy:'percentage',versions:[{version_id:gateway.version,percentage:100}],
      annotations:{'workers/message':message}})});
  check(response.ok);
  const {success,result}=await response.json();
  check(success===true && typeof result?.id==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result.id)
    && result.id!==approval.gatewayDeployment);
  async function readGateway(){
    const r=await send(url+'?per_page=2',{method:'GET',redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+readToken,Accept:'application/json'}});
    check(r.ok);
    const history=await r.json();
    const [live,previous]=history.result?.deployments??[];
    const single=(row,id,version)=>row?.id===id && row.versions?.length===1 &&
      row.versions[0].version_id===version && row.versions[0].percentage===100;
    check(history.success===true && single(live,result.id,gateway.version) &&
      single(previous,approval.gatewayDeployment,primary.config.cloudflareRouting.workers.GATEWAY.version) &&
      live.annotations?.['workers/message']===message && Date.parse(live.created_on)>=approval.from &&
      Date.parse(live.created_on)<=journal.permit());
    return verifyCloudflareRouting(next.config,readToken,next.pins,send);
  }
  const before=await readGateway();
  const probes=publicationCanaries(next.config,before,c.canaries,send);
  const results=await Promise.all([probes.checkVisible(recovery),probes.checkDenials(),probes.checkSitemap(recovery)]);
  check(results.every(v=>v===true) && isDeepStrictEqual(before,await readGateway()));
  await verify(recovery,recovery);
  check(isDeepStrictEqual(promoted,await cloud.readDeploymentHistory()));
  const ack=await journal.accept();
  const configLive={...next.config};
  delete configLive.cloudflareWithdrawal;
  await verifyBridgePredecessor({...inputs,config:configLive,bridgeConfig:config,
    candidateSha256:opened.id,deploymentId:promoted[0].id,active:{...recovery,routingVersion:ack.routingVersion},
    forward:{review,approval,approvalPin,successor:primary.config.cloudflareRouting}});
  return ack;
}
