import assert from 'node:assert/strict';
import {heldDispatch} from './held-dispatch.mjs';
import {migrationDigest} from './reconcile-current-data.mjs';
import {prepareForwardRecovery} from './forward-recovery.mjs';
import {forwardActivationPlan} from './forward-approval.mjs';
import {publishForwardRecovery} from './forward-writer.mjs';

const check=v=>assert.ok(v,'Invalid protected forward dispatch');

// Recovery is a new owner dispatch against the accepted successor. A primary
// switch approval, stale review, scheduled job or rerun cannot authorize it.
export function recoveryDispatch(env,now=Date.now()){
  if(!env.CATALOGUE_GATEWAY_ONCE)return;
  const action=JSON.parse(env.CATALOGUE_GATEWAY_ONCE);
  const held=heldDispatch(env,now);
  if(!Object.hasOwn(action,'kind')&&!held?.forward)return;
  check(held?.mode==='apply'&&held.forward===action.kind&&
    ['review-forward','apply-forward'].includes(action.kind));
  const review=action.kind==='review-forward';
  const fields=review?'from,kind,pin,until':'catalogueDeployment,checkedAt,from,gatewayDeployment,kind,pin,until';
  check(Object.keys(action).sort().join(',')===fields);
  if(review)check(action.pin===migrationDigest(held));
  else check(['catalogueDeployment','gatewayDeployment'].every(k=>
    typeof action[k]==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(action[k]))&&
    action.catalogueDeployment!==action.gatewayDeployment&&Number.isSafeInteger(action.checkedAt)&&action.checkedAt<=action.from&&
    action.until-action.checkedAt<=3600000&&action.until-now>90000);
  return action;
}

export async function runForwardDispatch(env,inputs){
  const command=recoveryDispatch(env);
  check(command&&inputs.routePin===env.CATALOGUE_WITHDRAWAL_ROUTING_SHA256);
  const key=Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY??'','base64');
  try{
    const context={...inputs,key};
    const fresh=await prepareForwardRecovery(context);
    check(fresh.candidateId===inputs.candidateId&&fresh.routePin===inputs.routePin&&
      fresh.checkedAt>=command.from&&fresh.checkedAt<command.until);
    if(command.kind==='review-forward'){
      // No deployment identifiers, account details or raw receipts in logs.
      return {outcome:'forward-reviewed',reviewDigest:migrationDigest(fresh),checkedAt:fresh.checkedAt};
    }
    const review={...fresh,checkedAt:command.checkedAt};
    const approval=forwardActivationPlan(review,command);
    check(migrationDigest(approval)===command.pin);
    const ack=await publishForwardRecovery({...context,review,approval,approvalPin:command.pin,
      writeToken:env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim()});
    check(ack.outcome==='accepted'&&ack.generation===review.recovery.generation);
    return {outcome:'forward-accepted',generation:ack.generation};
  }finally{key.fill(0)}
}
