import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {renewalPolicy,checkFrozenRenewal} from './paired-renewal-policy.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {bridgeWindow} from './bridge-window.mjs';

const check=value=>assert.ok(value,'Pair publication lacks exact authority');
export const rawDigest=s=>createHash('sha256').update(s).digest('hex');
const approved=new WeakSet();

// An external event never supplies its own authority. A first rollout needs
// the owner's one-use protected digest. Separate standing policy is required
// for a verified scheduled build with an identical frozen catalogue.
export function rolloutAuthority({env,mode,verified,prior,receipt,privatePlan,now=Date.now()}){
  const raw=env.PAIR_PUBLIC_REQUEST;
  const {candidate}=verified.result.draft;
  check(env.GITHUB_ACTIONS==='true'&&env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames'&&
    env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_RUN_ATTEMPT==='1'&&
    env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR&&env.GITHUB_ACTOR&&
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true'&&env.CATALOGUE_PUBLISHER_ENABLED==='false'&&
    !env.PRIVATE_PAIR_REQUEST&&!env.PAIR_REUSE_REVIEW&&!env.CATALOGUE_PAIR_PRIVATE_ONCE&&
    !env.CATALOGUE_GATEWAY_ONCE&&!env.CATALOGUE_HELD_BRIDGE&&!env.CATALOGUE_FROZEN_RESTORE_ONCE&&
    env.CATALOGUE_REVIEWED_STEAM_CORRECTION_ENABLED!=='true'&&verified.sample===false&&
    verified.result.rendered.full===true&&receipt.rendered.full===true&&
    digest(prior)===candidate.recoveryPredecessor&&digest(verified.result)===receipt.resultPin&&
    /^[a-f0-9]{64}$/.test(privatePlan));
  if(candidate.closedPages===true)check(raw&&receipt.closedPages===true&&
    verified.result.rendered.expires>now+65*60000&&candidate.predecessorPages<=now);
  let until,direct;
  if(raw){
    check(env.GITHUB_ACTOR_ID==='175027490'&&env.GITHUB_WORKFLOW==='Prepare protected paired renewal'&&
      env.GITHUB_EVENT_NAME==='workflow_dispatch'&&rawDigest(raw)===env.CATALOGUE_PAIR_PUBLIC_ONCE);
    const request=JSON.parse(raw);
    check(request.head===env.GITHUB_SHA&&request.from<=now&&Number.isSafeInteger(request.from)&&
      Number.isSafeInteger(request.until)&&request.until-request.from<=3600000&&
      request.plan===privatePlan&&digest(request.receipt)===digest(receipt)&&
      Number.isSafeInteger(request.run)&&Number.isSafeInteger(request.stagingRun));
    direct=request.clientAssets;
    until=request.until;
  }else{
    check(!env.CATALOGUE_PAIR_PUBLIC_ONCE);
    const policy=renewalPolicy(env,mode);
    checkFrozenRenewal({policy,verified,prior,now});
    direct=policy.clientAssets;
    until=now+3600000;
  }
  const window={from:now,until};
  check(now+10*60000<until&&bridgeWindow({...candidate,...window}));
  let consumed=false;
  if(direct!==undefined)check(typeof direct==='string'&&/^[a-f0-9]{64}$/.test(direct));
  return {window,direct,
    authorize(target){
      check(!consumed);
      const {CATALOGUE_HELD_BRIDGE:held,CATALOGUE_SCOPED_WITHDRAWAL_BODY:body}=target;
      const guard=JSON.parse(held),next=JSON.parse(body);
      const expected=structuredClone(candidate);
      for(const [a,b] of [[expected.successor,next.successor],[expected.servingRollback.release,next.servingRollback.release]]){
        check(/^[0-9a-f-]{36}$/.test(b.workerVersion)&&/^[0-9a-f]{64}$/.test(b.workerContentEtag));
        Object.assign(a,{workerVersion:b.workerVersion,workerContentEtag:b.workerContentEtag});
      }
      assert.deepEqual(next,{...expected,...window});
      check(guard.body===rawDigest(body)&&guard.head===env.GITHUB_SHA&&guard.from===now&&guard.until===until&&
        guard.mode==='apply'&&target.CATALOGUE_PUBLISHER_MODE==='apply'&&target.GITHUB_RUN_ID===env.GITHUB_RUN_ID&&
        target.GITHUB_SHA===env.GITHUB_SHA&&Date.now()<until);
      consumed=true;
      approved.add(Object.freeze(target));
      return target;
    }};
}

export function hasPairAuthority(env){
  return approved.has(env);
}
