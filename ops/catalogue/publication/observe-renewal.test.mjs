import test from 'node:test';
import assert from 'node:assert/strict';
import { observeRenewal } from './observe-renewal.mjs';

function fixture({ claim = null, live = 'a', pending = 0, changed = false, latest = 'b' } = {}) {
  const release = workerVersion => ({ workerVersion, epoch: 2, generation: 'g', expiresAt: 12_000_000 });
  const candidate = { active: release('a'), successor: release('b'), kind: 'generation', until: 100 };
  let reads = 0;
  const cloud = { readDeployment: async () => live, readLatestVersion: async () => latest,
    readLedger: async () => ({ pending, generation: 'g', epoch: changed ? ++reads : 2, manifestSha256: 'g' }) };
  const control = { prepare(sql) {
    assert.match(sql, /^SELECT /);
    return { bind: key => ({ first: async () => key === 1 ? { candidate_sha256: 'id' } : claim }) };
  } };
  return observeRenewal({ candidate, id: 'id' }, cloud, control, {}, () => 101);
}

test('expired unclaimed generation never produces an activation or an inferred binding pin', async () => {
  assert.deepEqual(await fixture(), { outcome: 'renewal-state-observed', kind: 'generation',
    queueExpired: true, journal: 'unclaimed', deployed: 'predecessor', latestIsLive: false,
    frozenLiveSource: false, pinnedBindingsVerified: false, certificateMatches: true, pendingVisibility: false, expired: false,
    expiresAt: 12_000_000, leadStarts: 3_000_000, prepareBefore: 11_100_000 });
});

test('distinguishes conflicting ownership, unfinished claims and exact acceptance from visibility', async () => {
  const claim = { candidate_sha256: 'id', target: 'b' };
  assert.equal((await fixture({ claim })).journal, 'claimed');
  assert.equal((await fixture({ claim: { ...claim, target: 'c' } })).journal, 'conflict');
  const observed = await fixture({ claim: { ...claim, accepted_utc: 'time' }, live: 'b', pending: 1 });
  assert.equal(observed.journal, 'accepted');
  assert.equal(observed.certificateMatches, false);
  assert.equal(observed.pendingVisibility, true);
  await assert.rejects(fixture({ live: 'other' }), /outside signed pair/);
  await assert.rejects(fixture({ changed: true }), /changed during observation/);
});

test('warns under a hold and after a missed window without authorizing a retry',async()=>{
  const {renewalWarning}=await import('./observe-renewal.mjs');
  const state={...await fixture(),pinnedBindingsVerified:true};
  const env={CATALOGUE_AUTO_RENEWAL:'true',CATALOGUE_PUBLISHER_ENABLED:'true',CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'};
  assert.match(renewalWarning(state,env,101),/Never replay/);
  assert.match(renewalWarning(state,env,state.prepareBefore),/fresh issuance/);
  const accepted={...state,deployed:'successor',journal:'accepted',latestIsLive:true};
  assert.match(renewalWarning(accepted,env,101),/frozen source/);
  accepted.frozenLiveSource=true;
  assert.equal(renewalWarning(accepted,env,101),null);
  assert.match(renewalWarning({...accepted,pairedRenewalRequired:true},env,101),/paired certificate renewal/);
  assert.match(renewalWarning(accepted,{...env,CATALOGUE_SCOPED_PUBLICATION_HOLD:'true'},101),/gated/);
  assert.match(renewalWarning(accepted,env,state.leadStarts),/window open/);
  assert.match(renewalWarning({outcome:'renewal-observation-unavailable'},env,101),/Reconcile/);
});

test('separates frozen successor evidence from the live source, stage and pending mutations',async()=>{
  const {inspectFrozenStage}=await import('./observe-renewal.mjs');
  const {migrationDigest}=await import('./reconcile-current-data.mjs');
  const receipt={projectionDigest:'a',before:'42',visibleIdentitySha256:'b'};
  const candidate={source:{kind:'frozen-projection',complete:true,projectionSha256:'a',controlsSha256:'c'},
    successor:{projectionSha256:'a',sourceControlsSha256:'c'},
    plan:{manifest:{artifacts:{d1:migrationDigest(receipt)},visibleIdentitySha256:'b'}}};
  const result=await inspectFrozenStage(candidate,receipt,{controls:async()=>({restricted:true,sha256:'c'}),
    reconcile:async cutoff=>{assert.equal(cutoff,'42');return false}});
  assert.deepEqual(result,{frozenSuccessor:true,controlsMatch:true,freezeRestricted:true,servingReceiptMatches:true,sourcePrefixMatches:false});
  const changed=await inspectFrozenStage(candidate,{...receipt,before:'43'},{controls:async()=>({restricted:true,sha256:'d'}),
    reconcile:async()=>assert.fail('never query against a changed receipt')});
  assert.equal(changed.controlsMatch,false);
  assert.equal(changed.servingReceiptMatches,false);
  assert.equal(changed.sourcePrefixMatches,null);
});
