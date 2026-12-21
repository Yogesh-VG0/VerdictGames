import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inactiveVersion,verifyInactiveCursor} from './inactive-upload.mjs';

test('a copied object, workflow input or different inactive upload cannot grant staging authority',async()=>{
  assert.throws(()=>inactiveVersion({previous:'existing'}, {workerVersion:'existing'}, 'queue'));
  const pin='7'.repeat(64);
  const policy={kind:'frozen-pair-rotation-v1',head:'a'.repeat(40),application:pin,static:pin,source:pin,controls:pin,
    table:pin,denied:pin,names:pin,epoch:4,ring:[['a','b'],['c','d'],['e','f']].map(pair=>pair.map(s=>s.repeat(12)))};
  const env={GITHUB_ACTIONS:'true',GITHUB_ACTOR:'runner',GITHUB_TRIGGERING_ACTOR:'runner',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_SHA:policy.head,
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_PUBLISHER_ENABLED:'false',
    GITHUB_WORKFLOW:'Prepare protected paired renewal',GITHUB_EVENT_NAME:'schedule'};
  let touched=false;
  for(const inactive of [undefined,{}, {version:{workerVersion:'other'},hash:pin}]){
    const raw=JSON.stringify({...policy,inactive});
    await assert.rejects(verifyInactiveCursor({
      env:{...env,CATALOGUE_PAIR_POLICY:raw,CATALOGUE_PAIR_POLICY_ENABLED:createHash('sha256').update(raw).digest('hex')},
      mode:{leadHours:6,full:true},cloud:{readDeploymentHistory(){touched=true;}}
    }));
  }
  assert.equal(touched,false);
});
