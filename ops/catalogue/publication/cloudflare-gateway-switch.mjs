import assert from 'node:assert/strict';
import {certificateGrant} from './certificate-recovery.mjs';
import { isDeepStrictEqual } from 'node:util';
import { migrationDigest } from './reconcile-current-data.mjs';
import { withdrawalRoute } from './cloudflare-transition.mjs';
import { verifyPageGapIngress, verifyClosedPredecessor, verifyHeldWithdrawalIngress, verifyPairIngress, verifyCloudflareRouting, inspectStagedGateway } from './cloudflare-routing.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const check = ok => assert.ok(ok, 'Gateway approval, publication fence or deployment history differs');

// The owner reviews the digest independently of the routing proof. Neither
// this description nor an existing publication approval permits a deployment.
export function buildGatewayApproval(opened,config,routePin,priorDeploymentId,from,until) {
  const {active,successor} = opened.candidate;
  check(uuid(priorDeploymentId) && Number.isSafeInteger(from) && Number.isSafeInteger(until) &&
    from >= opened.candidate.from && from < until && until <= opened.candidate.until);
  const before = withdrawalRoute(config,opened,routePin,active,from);
  const after = withdrawalRoute(config,opened,routePin,successor,from);
  check(before?.phase === 'active' && after?.phase === 'successor');
  const gateway = before.config.cloudflareRouting.workers.GATEWAY;
  return {kind:'withdrawal-gateway-once-v1',candidate:opened.id,routePin,priorDeploymentId,from,until,
    gateway:gateway.name,previous:gateway.version,next:after.config.cloudflareRouting.workers.GATEWAY.version};
}

// Only a live, unaccepted managed claim may consume its promotion-intent proof.
// The activation-intent proof is reserved exclusively for certificate retry.
const fence = `FROM hosted_publication_transition h
  JOIN hosted_publication_candidate q ON q.slot=1 AND h.candidate_sha256=q.candidate_sha256
  WHERE h.predecessor=? AND h.target=? AND h.candidate_sha256=? AND h.accepted_utc IS NULL
  AND (SELECT count(*) FROM hosted_publication_transition_event e
    WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.target=h.target
    AND e.candidate_sha256=h.candidate_sha256 AND e.event IN ('claimed','promotion-intent','activation-intent'))=3
  AND NOT EXISTS(SELECT 1 FROM hosted_publication_transition_event e
    WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event IN ('rollback-intent','recovered'))`;

// Called only after opening and verifying the queued signature and activating
// the exact successor certificate. The provider has no multi-service CAS:
// use the protected publisher's exclusive writer and deploy one gateway once.
// A second invocation may reconcile a lost response but cannot redeliver it.
export async function switchWithdrawalGateway({opened,config,routePin,approval,approvalPin,
  control,hold,cloud,readToken,writeToken,reconcileDeployment,resumeCertificate=false,send=fetch,clock=Date.now,
  wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const {active,successor} = opened.candidate;
  if(resumeCertificate)check(opened.candidate.predecessorPages && uuid(reconcileDeployment) && !writeToken);
  const beforeCertificate=opened.candidate.predecessorPages && (!reconcileDeployment || resumeCertificate);
  const {priorDeploymentId,from,until} = approval;
  const grant=certificateGrant(opened.candidate,clock());
  if(grant)check(resumeCertificate===!grant.acknowledgeOnly && !writeToken && grant.deployment===reconcileDeployment &&
    grant.route===routePin && grant.original===approvalPin);
  const settleMs=10000;
  const verify = () => {
    const now = clock();
    check(now >= from && (grant ? certificateGrant(opened.candidate,now)?.until===grant.until : now < until) && migrationDigest(approval) === approvalPin &&
      isDeepStrictEqual(approval,buildGatewayApproval(opened,config,routePin,priorDeploymentId,from,until)));
  };
  verify();
  const prior = grant ? null : withdrawalRoute(config,opened,routePin,active,clock());
  const next = withdrawalRoute(config,opened,routePin,successor,clock());
  const url = 'https://api.cloudflare.com/client/v4/accounts/'+config.accountId+'/workers/scripts/'+approval.gateway+'/deployments';
  const message = 'Verdict Games gateway '+approvalPin;
  const ids = [active.workerVersion,successor.workerVersion,opened.id];
  // Queue slot, transition PK and one claim's five possible events only.
  const stmt = (sql,...args) => control.prepare(sql,64).bind(...args);
  const proof = JSON.stringify({gatewayApproval:approvalPin});
  async function state(){
    const [worker,ledger,row] = await Promise.all([cloud.readDeployment(),cloud.readLedger(),
      stmt(`SELECT h.claim_utc,(SELECT e.proof FROM hosted_publication_transition_event e
        WHERE e.predecessor=h.predecessor AND e.claim_utc=h.claim_utc AND e.event='promotion-intent') AS proof
        ${fence}`,...ids).first()]);
    const required=beforeCertificate ? active : successor;
    check(worker===successor.workerVersion && ledger.generation===required.generation &&
      ledger.manifestSha256===required.generation && ledger.pending===0 && ledger.epoch===successor.epoch &&
      row && Date.parse(row.claim_utc)>=opened.candidate.from && Date.parse(row.claim_utc)<=clock());
    return row;
  }
  async function request(body){
    const token=body?writeToken:readToken;
    check(typeof token==='string'&&/^[A-Za-z0-9_-]{20,}$/.test(token));
    const response=await send(url+(body?'':'?per_page=2'),{method:body?'POST':'GET',redirect:'manual',
      signal:AbortSignal.timeout(8000),cache:'no-store',headers:{Authorization:'Bearer '+token,
        Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!response.ok){await response.body?.cancel();throw Error('Gateway deployment needs reconciliation');}
    const data=await response.json();
    check(data.success===true && data.result);
    return data.result;
  }
  const isVersion=(row,version)=>uuid(row?.id)&&row.versions?.length===1&&
    row.versions[0].percentage===100&&row.versions[0].version_id===version;
  const incumbent=row=>isVersion(row,approval.previous)&&row.id===priorDeploymentId;
  const history=async()=> (await request()).deployments;
  const initial=await state();
  let deployment;
  if(reconcileDeployment!==undefined){
    // Reconcile the original one-shot proof without arming a second dispatch.
    check(uuid(reconcileDeployment)&&initial.proof===proof);
  } else if(initial.proof===null){
    check(typeof writeToken==='string'&&/^[A-Za-z0-9_-]{20,}$/.test(writeToken));
    if(opened.candidate.closedPages===true)
      await verifyPageGapIngress(prior.config,readToken,prior.pins,opened.candidate.predecessorPages,send);
    else if(opened.candidate.predecessorPages) await verifyCloudflareRouting(prior.config,readToken,prior.pins,send);
    else if(opened.candidate.servingRollback?.previousBridge)
      await verifyClosedPredecessor(prior.config,readToken,prior.pins,send);
    else await verifyHeldWithdrawalIngress(prior.config,readToken,prior.pins,prior.config.applicationBuild,send);
    await inspectStagedGateway(next.config,prior.config,readToken,send,until);
    check(incumbent((await history())[0]));
    verify();
    const permit=await hold({batchSha256:approvalPin,writes:1});
    check(permit?.batchSha256===approvalPin && permit.rows===1 && clock()<permit.deadline);
    verify();
    const result=await stmt(`UPDATE hosted_publication_transition_event SET proof=?
      WHERE predecessor=? AND target=? AND candidate_sha256=? AND claim_utc=?
      AND event='promotion-intent' AND proof IS NULL AND EXISTS(SELECT 1 ${fence} AND h.claim_utc=?)
      RETURNING proof`,proof,...ids,initial.claim_utc,...ids,initial.claim_utc).first();
    check(result?.proof===proof);
    const confirmed=await state();
    check(confirmed.proof===proof && confirmed.claim_utc===initial.claim_utc && incumbent((await history())[0]) &&
      clock()+8000<permit.deadline && clock()+8000+settleMs<until);
    verify();
    const resultId=(await request({strategy:'percentage',versions:[{version_id:approval.next,percentage:100}],
      annotations:{'workers/message':message}})).id;
    check(uuid(resultId));
    deployment=resultId;
  } else check(initial.proof===proof);
  const [live,previous]=await history();
  check((reconcileDeployment===undefined||live?.id===reconcileDeployment)&&
    incumbent(previous)&&isVersion(live,approval.next)&&live.id!==previous.id&&
    live.annotations?.['workers/message']===message&&(!deployment||deployment===live.id)&&
    Date.parse(live.created_on)>=from&&Date.parse(live.created_on)<until);
  // The provider can acknowledge a new deployment while the previous
  // gateway is still serving. Allow propagation before the first public
  // probe. Never retry a write or accept a failed verification.
  if(deployment){
    check(clock()+settleMs<until);
    await wait(settleMs);
    verify();
    const settled=await state();
    check(settled.proof===proof && settled.claim_utc===initial.claim_utc &&
      isDeepStrictEqual((await history())[0],live));
  }
  const route=grant && !grant.acknowledgeOnly
    ? await verifyHeldWithdrawalIngress(next.config,readToken,next.pins,config.cloudflareWithdrawal.applicationBuild,send)
    : beforeCertificate
    ? await verifyPairIngress(next.config,readToken,next.pins,config.cloudflareWithdrawal.applicationBuild,opened.candidate,clock(),send)
    : await verifyCloudflareRouting(next.config,readToken,next.pins,send);
  const final=await state();
  check(final.proof===proof&&final.claim_utc===initial.claim_utc&&isDeepStrictEqual((await history())[0],live));
  verify();
  return {deploymentId:live.id,routingVersion:route.routingVersion,reconciled:!deployment};
}
