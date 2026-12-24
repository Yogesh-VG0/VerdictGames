import assert from 'node:assert/strict';
import test from 'node:test';
import {eligibleAdmission} from './storefront-admission.mjs';
const slot='2026-12-24T08:53:00.000Z';
const now=Date.parse(slot)+20000;
const sha='c'.repeat(40),chunk='220yihr713_el.js';
const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,GITHUB_RUN_ATTEMPT:'1',
  GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',CATALOGUE_ROTATION_CLAIMED:'true',AUTOMATIC_SLOT:slot,
  CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_VERCEL_ROTATION:sha+':'+chunk,VERDICT_VERCEL_HOME_CHUNK:chunk,
  VERDICT_STOREFRONT_ADMISSION:'igdb-steam-v1:10f15f968af22bb2131bd7d1c166a7c5a86e1e6a4e2065077c055376f1cd37fc'};
const proof={observedAt:slot,state:'qualified-private-proposal',record:{igdb_id:100,slug:'sample',release_status:'released',rawg_id:null}};
const lane={lane:'igdb-storefront',providerId:100,slug:'sample'};
test('only current, verified storefront releases in claimed slots qualify',()=>{
  assert.ok(eligibleAdmission(env,slot,proof,lane,now));
  assert.equal(eligibleAdmission({},slot,proof,lane,now),false);
  for(const change of [{lane:'console'},{providerId:101},{slug:'other'}])
    assert.equal(eligibleAdmission(env,slot,proof,{...lane,...change},now),false);
  assert.equal(eligibleAdmission(env,slot,{...proof,record:{...proof.record,release_status:'upcoming'}},lane,now),false);
  for(const field of Object.keys(env)) assert.throws(()=>eligibleAdmission({...env,[field]:'wrong'},slot,proof,lane,now));
  assert.throws(()=>eligibleAdmission(env,slot,proof,lane,now+86400000));
  assert.throws(()=>eligibleAdmission(env,slot,{...proof,observedAt:'2026-12-23'},lane,now));
});
