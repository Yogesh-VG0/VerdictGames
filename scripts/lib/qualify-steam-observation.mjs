import assert from 'node:assert/strict';
import {migrationDigest} from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import {verifyPreparedSteamCorrection} from './prepare-steam-score-corrections.mjs';
import {alignedCandidate} from './aligned-steam-review.mjs';

// An export of a PostgreSQL real at extra_float_digits=0 has six significant
// digits. The guarded queue reads these two columns as double precision.
// Require a new exact source read, including the original microsecond revision.
// Never round the authoritative row or carry over an incompatible proposal.
export function qualifySteamObservation(snapshot,source,evidence,now=Date.now()){
  const exact=migrationDigest(source);
  const exported={...source};
  for(const key of ['confidence','igdb_rating']){
    if(exported[key]!==null){
      assert.ok(Number.isFinite(exported[key]));
      exported[key]=Number(exported[key].toPrecision(6));
    }
  }
  const prior=migrationDigest(snapshot);
  assert.ok([exact,migrationDigest(exported)].includes(prior) &&
    [prior,exact].includes(evidence.sourceRowSha256),'Source or observation changed');
  const aligned=source.steam_total_count===source.review_count;
  assert.equal(evidence.status,aligned?'counts-stale':'prepared');
  const sample={...evidence,sourceRowSha256:exact};
  if(exact!==evidence.sourceRowSha256)sample.originalSourceRowSha256=evidence.sourceRowSha256;
  if(aligned)return alignedCandidate(source,sample,now);
  const observation={...sample,sourceRevision:source.source_revision};
  verifyPreparedSteamCorrection(source,observation,now);
  const plan=[{game_id:source.id,source,observation}];
  return {plan,planSha256:migrationDigest(plan),auditSha256:migrationDigest(sample)};
}
