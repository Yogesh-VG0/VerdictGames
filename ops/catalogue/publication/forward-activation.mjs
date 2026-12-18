import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {inspectForwardFence, prepareForwardRecovery} from './forward-recovery.mjs';
import {verifyBridgePredecessor} from './verified-bridge-predecessor.mjs';
import {withdrawalRoute} from './cloudflare-transition.mjs';

import {forwardActivationPlan} from './forward-approval.mjs';

const sha=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value);
const check=ok=>assert.ok(ok,'Forward recovery activation pin or predecessor changed');
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export async function verifyForwardGateway({opened,config,routePin,approval,readToken,clock=Date.now,send=fetch}){
  const now=clock();
  check(now>=approval.from && now<approval.until && /^[a-f0-9]{32}$/.test(config.accountId) &&
    typeof readToken==='string' && /^[A-Za-z0-9_-]{20,}$/.test(readToken));
  const route=withdrawalRoute(config,opened,routePin,opened.candidate.successor,now);
  const current=route.config.cloudflareRouting.workers.GATEWAY;
  const url='https://api.cloudflare.com/client/v4/accounts/'+config.accountId+'/workers/scripts/'+current.name+'/deployments?per_page=2';
  const response=await send(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Bearer '+readToken,Accept:'application/json'}});
  check(response.status===200);
  const {success,result}=await response.json();
  const [live,previous]=result?.deployments??[];
  const single=(deployment,version)=>uuid(deployment?.id)&&deployment.versions?.length===1&&
    deployment.versions[0].percentage===100&&deployment.versions[0].version_id===version;
  check(success===true && single(live,current.version) && live.id===approval.gatewayDeployment &&
    single(previous,config.cloudflareRouting.workers.GATEWAY.version) && previous.id!==live.id &&
    /^Verdict Games gateway [a-f0-9]{64}$/.test(live.annotations?.['workers/message']) &&
    Date.parse(previous.created_on)<Date.parse(live.created_on) && Date.parse(live.created_on)>=opened.candidate.from &&
    Date.parse(live.created_on)<=now && clock()<approval.until);
  return digest([live,previous]);
}

// Verify only. A journaled writer must preserve the original acceptance,
// acquire its own metered claim and support the recovery as a serving predecessor.
export async function verifyForwardActivation(inputs){
  const {approval,approvalPin,review,config,routePin,clock=Date.now}=inputs;
  const authorize=()=>check(sha(approvalPin) && digest(approval)===approvalPin &&
    isDeepStrictEqual(approval,forwardActivationPlan(review,approval)) &&
    review.candidateId===inputs.candidateId && review.routePin===routePin &&
    clock()>=approval.from && clock()<approval.until);
  authorize();
  const initial=await inspectForwardFence(inputs);
  const {opened}=initial;
  check(initial.claim===review.claim && opened.candidate.denied.length===7);
  const gateway=()=>verifyForwardGateway({...inputs,opened});
  const first=await gateway();
  const verified=await prepareForwardRecovery(inputs);
  check(isDeepStrictEqual({...verified,checkedAt:review.checkedAt},review));
  const current=withdrawalRoute(config,opened,routePin,opened.candidate.successor,clock());
  const currentConfig={...current.config};
  delete currentConfig.cloudflareWithdrawal;
  const bridge=await verifyBridgePredecessor({...inputs,config:currentConfig,bridgeConfig:config,
    active:{...opened.candidate.successor,routingVersion:current.pins.routingVersion},
    candidateSha256:inputs.candidateId,deploymentId:approval.catalogueDeployment});
  check(bridge.latestUpload===review.recovery.workerVersion && first===await gateway());
  const final=await inspectForwardFence(inputs);
  check(final.queueHash===initial.queueHash && final.claim===initial.claim);
  authorize();
  const checkedAt=clock();
  check(checkedAt>=initial.start && checkedAt<approval.until);
  return {approvalPin,checkedAt,predecessor:bridge.generation,target:review.recovery.generation};
}
