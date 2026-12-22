import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hasPairAuthority,rawDigest,rolloutAuthority} from './paired-rollout-authority.mjs';
import {heldDispatch} from './held-dispatch.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {publicRequest} from './publish-verified-pair.mjs';

function fixture(){
  const now=Date.now();
  const pin='a'.repeat(64),head='b'.repeat(40),prior={x:'prior'};
  const active={assetSha256:pin,sourceControlsSha256:pin,sitemapSha256:pin,projectionSha256:pin,epoch:4,expiresAt:now+7200000};
  const candidate={active,successor:{...active,expiresAt:now+10800000},predecessorPages:now+7200000,
    servingRollback:{tableGeneration:pin,previousBridge:{},release:{}},recoveryPredecessor:digest(prior)};
  const verified={sample:false,result:{rendered:{full:true},draft:{candidate}}};
  const receipt={rendered:{full:true},resultPin:digest(verified.result)};
  const request={from:now,until:now+3600000,head,receipt,run:123,stagingRun:234,plan:pin};
  const raw=JSON.stringify(request);
  const env={GITHUB_ACTIONS:'true',GITHUB_ACTOR_ID:'175027490',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',
    GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_WORKFLOW:'Prepare protected paired renewal',
    GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:head,GITHUB_REF:'refs/heads/main',
    CATALOGUE_PUBLISHER_ENABLED:'false',CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',
    PAIR_PUBLIC_REQUEST:raw,CATALOGUE_PAIR_PUBLIC_ONCE:rawDigest(raw)};
  return {env,verified,prior,receipt,privatePlan:pin,now};
}

test('public authority rejects a private grant, stale receipt, changed head, samples and replay',()=>{
  const args=fixture();
  assert.equal(publicRequest(args.env).stagingRun,234);
  for(const patch of [{CATALOGUE_PAIR_PUBLIC_ONCE:''},{CATALOGUE_PAIR_PRIVATE_ONCE:'private'},
    {GITHUB_RUN_ATTEMPT:'2'},{GITHUB_SHA:'f'.repeat(40)},{GITHUB_ACTOR_ID:'363931734'},{CATALOGUE_GATEWAY_ONCE:'busy'}])
    assert.throws(()=>rolloutAuthority({...args,env:{...args.env,...patch}}));
  for(const patch of [{verified:{...args.verified,sample:true}},{privatePlan:'c'.repeat(64)},{prior:{}},{now:args.now+3600000}])
    assert.throws(()=>rolloutAuthority({...args,...patch}));
  assert.equal(hasPairAuthority(args.env),false);
});

test('public authority is process-local and constrains the exact candidate except staged version IDs',()=>{
  const args=fixture();
  const {window,authorize}=rolloutAuthority(args);
  const final=structuredClone({...args.verified.result.draft.candidate,...window});
  for(const lane of [final.successor,final.servingRollback.release])
    Object.assign(lane,{workerVersion:'11111111-1111-4111-8111-111111111111',workerContentEtag:'d'.repeat(64)});
  const target=value=>{
    const body=JSON.stringify(value),pin='8'.repeat(64);
    return {...args.env,CATALOGUE_SCOPED_WITHDRAWAL_BODY:body,CATALOGUE_PUBLISHER_MODE:'apply',
      CATALOGUE_WITHDRAWAL_ROUTING_SHA256:pin,CATALOGUE_PUBLISHER_STAGED_RELEASE:rawDigest(body),
      CATALOGUE_GATEWAY_ONCE:JSON.stringify({pin,...window}),
      CATALOGUE_HELD_BRIDGE:JSON.stringify({mode:'apply',head:args.env.GITHUB_SHA,body:rawDigest(body),route:pin,...window})};
  };
  assert.throws(()=>authorize(target({...final,withdrawal:{}})));
  const authorized=authorize(target(final));
  assert.equal(heldDispatch(authorized).mode,'apply');
  assert.throws(()=>authorize(target(final)));
  assert.equal(hasPairAuthority({...authorized}),false);
  assert.throws(()=>heldDispatch({...authorized}));
});

test('public handoff reserves the entire remaining authorization plus five minutes', async()=>{
  const {requireLiveCoverage}=await import('./verify-private-release.mjs');
  const now=Date.now(), end=now+1800000;
  assert.equal(requireLiveCoverage(end+300001,now,end),end);
  assert.throws(()=>requireLiveCoverage(end+300000,now,end));
  assert.throws(()=>requireLiveCoverage(end+300001,now));
  assert.throws(()=>requireLiveCoverage(now+3900000,now));
  assert.equal(requireLiveCoverage(now+3900001,now),now+3600000);
  for(const until of [NaN,null,now-1,now+600000,now+3600001,String(end)])
    assert.throws(()=>requireLiveCoverage(now+7200000,now,until));
});

test('a separate, exact owner pin binds a retained source and readback',()=>{
  const {env}=fixture(), req=JSON.parse(env.PAIR_PUBLIC_REQUEST);
  const pin=body=>({...env,PAIR_PUBLIC_REQUEST:JSON.stringify(body),CATALOGUE_PAIR_PUBLIC_ONCE:rawDigest(JSON.stringify(body))});
  req.sourceHead='c'.repeat(40);
  req.readback='d'.repeat(64);
  req.receipt.reuseReview={planPin:req.plan};
  assert.equal(publicRequest(pin(req)).sourceHead,req.sourceHead);
  assert.throws(()=>publicRequest({...pin(req),PAIR_PUBLIC_REQUEST:JSON.stringify({...req,run:999})}));
  for(const patch of [{sourceHead:'main'},{sourceHead:req.head},{plan:'e'.repeat(64)},{readback:''},
    {receipt:{...req.receipt,closedPages:true}}])
    assert.throws(()=>publicRequest(pin({...req,...patch})));
});
