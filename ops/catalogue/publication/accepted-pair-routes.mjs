import assert from 'node:assert/strict';
import {sealPair,openPair} from './paired-artifact.mjs';
import {buildCloudflareTransition} from './cloudflare-transition.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const check=value=>assert.ok(value,'Accepted paired route receipt mismatch');

function validate({opened,held,staged,routePin,receipt}){
  const {candidate,id}=opened;
  const {successor}=candidate;
  check(candidate.servingRollback?.previousBridge&&Number.isSafeInteger(candidate.predecessorPages)&&
    ['accepted','reconciled'].includes(receipt.outcome)&&receipt.workerVersion===successor.workerVersion&&
    receipt.generation===successor.generation&&digest(candidate)===id);
  const transition=buildCloudflareTransition(opened,{active:held,
    successor:{...held,cloudflareRouting:staged.successor},recovery:{...held,cloudflareRouting:staged.recovery}});
  check(digest(transition)===routePin&&transition.routes.successor.routingVersion===receipt.routingVersion);
  return {kind:'accepted-pair-routes-v1',id,held,staged,routePin};
}

// Persist the exact accepted routes in the same compare-and-set as the
// acceptance receipt. A later job still verifies the signed journal and
// deployed routing independently. This receipt cannot authorize a switch.
export function sealAcceptedRoutes({opened,held,staged,routePin,receipt,key}){
  const record=validate({opened,held,staged,routePin,receipt});
  const bytes=sealPair(record,key);
  check(bytes.length<=32000);
  return {pin:digest(record),ciphertext:bytes.toString('base64')};
}

export function readAcceptedRoutes({opened,claim,key,base}){
  check(claim.candidate_sha256===opened.id&&Date.parse(claim.accepted_utc)>=Date.parse(claim.claim_utc));
  const receipt=JSON.parse(claim.receipt);
  const sealed=receipt.pairedRoutes;
  check(sealed&&/^[0-9a-f]{64}$/.test(sealed.pin)&&typeof sealed.ciphertext==='string'&&sealed.ciphertext.length<=43000);
  const record=openPair(Buffer.from(sealed.ciphertext,'base64'),key,sealed.pin);
  const {held,staged,routePin}=record;
  check(held.accountId===base.accountId&&held.sourceProjectRef===base.sourceProjectRef);
  assert.deepEqual(record,validate({opened,held,staged,routePin,receipt}));
  return {held,staged,routePin};
}
