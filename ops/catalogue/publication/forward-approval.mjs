import assert from 'node:assert/strict';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
const check=ok=>assert.ok(ok,'Forward recovery activation pin or predecessor changed');
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const sha=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value);

// The digest must be reviewed independently. No accepted primary approval,
// transition or previously attempted deployment authorizes this second hop.
export function forwardActivationPlan(review,{catalogueDeployment,gatewayDeployment,from,until}){
  check(review?.kind==='withdrawal-forward-recovery-review-v1' &&
    [review.candidateId,review.routePin,review.claim,review.documentGeneration,review.denials].every(sha) &&
    [review.checkedAt,review.until,from,until].every(Number.isSafeInteger) &&
    review.checkedAt<=from && from<until && until<=review.until && until-review.checkedAt<=3600000 &&
    uuid(catalogueDeployment)&&uuid(gatewayDeployment)&&catalogueDeployment!==gatewayDeployment);
  for(const key of ['generation','workerVersion','routingVersion']){
    const valid=key==='generation'?sha:key==='workerVersion'?uuid:v=>typeof v==='string'&&/^cf_[a-f0-9]{64}$/.test(v);
    check(valid(review.current?.[key]) && valid(review.recovery?.[key]) && review.current[key]!==review.recovery[key]);
  }
  return {kind:'withdrawal-forward-activation-v1',review:digest(review),catalogueDeployment,gatewayDeployment,from,until};
}
