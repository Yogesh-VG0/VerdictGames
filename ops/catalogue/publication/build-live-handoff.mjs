import assert from 'node:assert/strict';
import {migrationDigest} from './reconcile-current-data.mjs';

export function liveBundlePins({candidate, release}, previous, pages) {
  const {active,successor,servingRollback}=candidate;
  assert.ok(servingRollback.tableGeneration && servingRollback.previousBridge &&
    active.assetSha256===successor.assetSha256 && active.epoch===successor.epoch &&
    active.sourceControlsSha256===successor.sourceControlsSha256 &&
    active.projectionSha256===successor.projectionSha256 &&
    previous.generation===active.generation && previous.expiresAt===active.expiresAt &&
    release.generation===successor.generation && release.expiresAt===successor.expiresAt &&
    migrationDigest(candidate.plan.manifest)===release.generation &&
    Number.isSafeInteger(pages) && pages<=previous.expiresAt && previous.expiresAt<release.expiresAt);
  const old={generation:previous.generation,expiresAt:previous.expiresAt};
  const api=release.gameApi.map(([path,panel])=>{
    assert.equal(panel.expiresAt,release.expiresAt);
    return [path,{...panel,expiresAt:old.expiresAt}];
  });
  assert.deepEqual({...release,...old,gameApi:api},previous);
  return {old,define:{VG_SIGNED_HANDOFF:JSON.stringify({previous:old.generation,next:release.generation,pages})}};
}
