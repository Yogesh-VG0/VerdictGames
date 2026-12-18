import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {checkHeldBody} from './held-dispatch.mjs';

const raw = JSON.stringify({from:1,until:400,retireExpiredServing:'d'.repeat(64),
  plan:{manifest:{withdrawalRoutingHandoff:{},bridgeDocuments:{}}},
  withdrawal:{targets:['software']},scopedWithdrawalRecovery:{}});
for (const mode of ['queue-scoped-withdrawal','apply']) {
  const p = {mode,from:100,until:200,body:createHash('sha256').update(raw).digest('hex'),
    route:'b'.repeat(64),head:'c'.repeat(40)};
  const env = {GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',
    GITHUB_WORKFLOW:'Catalogue publication',GITHUB_EVENT_NAME:'workflow_dispatch',
    GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_ACTOR_ID:'175027490',
    GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:p.head,CATALOGUE_PUBLISHER_MODE:mode,
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_PUBLISHER_ENABLED:'false',
    CATALOGUE_PUBLISHER_STAGED_RELEASE:p.body,CATALOGUE_WITHDRAWAL_ROUTING_SHA256:p.route,
    CATALOGUE_HELD_BRIDGE:JSON.stringify(p),CATALOGUE_GATEWAY_ONCE:mode==='apply'?
      JSON.stringify({pin:'e'.repeat(64),from:100,until:200}):''};
  if(mode==='apply') test('both guards must pin the same reconciliation-only deployment',()=>{
    const reconcileDeployment='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const held={...env,CATALOGUE_HELD_BRIDGE:JSON.stringify({...p,reconcileDeployment})};
    const gateway=JSON.stringify({...JSON.parse(env.CATALOGUE_GATEWAY_ONCE),reconcileDeployment});
    checkHeldBody({...held,CATALOGUE_GATEWAY_ONCE:gateway},raw,150);
    assert.throws(()=>checkHeldBody(held,raw,150));
    assert.throws(()=>checkHeldBody({...env,CATALOGUE_GATEWAY_ONCE:gateway},raw,150));
    assert.throws(()=>checkHeldBody({...held,CATALOGUE_GATEWAY_ONCE:gateway.replace(reconcileDeployment,'bad')},raw,150));
  });
  test(mode+' requires an exact held owner dispatch and the matching body',()=>{
    checkHeldBody(env,raw,100);
    for(const key of Object.keys(env)) assert.throws(()=>checkHeldBody({...env,[key]:key === 'CATALOGUE_PUBLISHER_MODE' ? (mode==='apply'?'queue-scoped-withdrawal':'apply') : 'changed'},raw,150),key);
    for(const now of [99,200]) assert.throws(()=>checkHeldBody(env,raw,now));
    assert.throws(()=>checkHeldBody(env,raw+' ',150));
    for(const changes of [{mode:'verify'},{route:p.body},{head:'a'.repeat(40)},{until:401},{until:4000000}]){
      assert.throws(()=>checkHeldBody({...env,CATALOGUE_HELD_BRIDGE:JSON.stringify({...p,...changes})},raw,150));
    }
  });
}
import {recoveryDispatch} from './forward-dispatch.mjs';
import {migrationDigest} from './reconcile-current-data.mjs';

test('a protected recovery review cannot authorize a switch or a replay',()=>{
  const p={forward:'review-forward',mode:'apply',from:100,until:200000,
    body:'a'.repeat(64),route:'b'.repeat(64),head:'c'.repeat(40)};
  const env={GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',
    GITHUB_WORKFLOW:'Catalogue publication',GITHUB_EVENT_NAME:'workflow_dispatch',
    GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_ACTOR_ID:'175027490',
    GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:p.head,CATALOGUE_PUBLISHER_MODE:p.mode,
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_PUBLISHER_ENABLED:'false',
    CATALOGUE_PUBLISHER_STAGED_RELEASE:p.body,CATALOGUE_WITHDRAWAL_ROUTING_SHA256:p.route,
    CATALOGUE_HELD_BRIDGE:JSON.stringify(p)};
  const action={kind:p.forward,from:p.from,until:p.until,pin:migrationDigest(p)};
  const open=(cmd,options={},now=150)=>recoveryDispatch({...env,CATALOGUE_GATEWAY_ONCE:JSON.stringify(cmd),...options},now);
  assert.deepEqual(open(action),action);
  for(const changes of [{kind:'apply-forward'},{extra:true},{pin:'a'.repeat(64)}])
    assert.throws(()=>open({...action,...changes}));
  for(const changes of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_EVENT_NAME:'schedule'},{GITHUB_SHA:'d'.repeat(40)}])
    assert.throws(()=>open(action,changes));
  const apply={...action,kind:'apply-forward',catalogueDeployment:'00000000-0000-4000-8000-000000000001',gatewayDeployment:'00000000-0000-4000-8000-000000000002',checkedAt:90};
  const gate={CATALOGUE_HELD_BRIDGE:JSON.stringify({...p,forward:apply.kind})};
  assert.throws(()=>open(apply));
  assert.deepEqual(open(apply,gate),apply);
  assert.throws(()=>open(apply,gate,110000));
  assert.throws(()=>open({...apply,checkedAt:101},gate));
  assert.throws(()=>open(action,gate));
});
