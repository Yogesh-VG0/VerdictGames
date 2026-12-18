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
