/** Offline sensitivity only. Node 24, read-only public catalogue export as argv[2]. */
import { DatabaseSync } from 'node:sqlite';
import { computeConfidence, computeProviderVerdict, computeVerdictScore, getVerdictLabel } from '../src/lib/utils/scoring.ts';
import { isReviewedSoftware } from '../src/lib/utils/public-safety.mjs';

const db = new DatabaseSync(process.argv[2], { readOnly: true });
const snapshot = db.prepare('SELECT detail FROM game ORDER BY rank').all().map(row => JSON.parse(row.detail));
db.close();

// Hold component scores fixed. Treat both critic aggregates as a single source
// of coverage, using the existing one-source confidence increment. No claim
// about which publications actually overlap is implied by this stress test.
const eligible = snapshot.filter(row => !isReviewedSoftware(row) && !row.is_provisional &&
  row.verdict_score > 0 && row.confidence >= 0 && Number.isFinite(row.confidence) &&
  ['MUST PLAY', 'WORTH IT', 'MIXED', 'SKIP'].includes(row.verdict_label));
const scores = eligible.map(row => {
  const before = computeVerdictScore(row.community_score, row.critic_score, row.confidence);
  const dual = row.critic_source_count === 2 && row.igdb_rating > 0 && row.rawg_metacritic > 0;
  const increment = computeConfidence(0, 2, 'none') - computeConfidence(0, 1, 'none');
  const confidence = dual ? Math.max(0, row.confidence - increment) : row.confidence;
  const after = computeVerdictScore(row.community_score, row.critic_score, confidence);
  return { id: row.id, before, after, dual, reproduced: before === row.verdict_score,
    labelChanged: getVerdictLabel(before, row.confidence, false, false) !== getVerdictLabel(after, confidence, false, false) };
});
const matched = scores.filter(row => row.reproduced);
const positions = key => new Map([...matched].sort((a, b) => b[key] - a[key] || a.id.localeCompare(b.id))
  .map((row, i) => [row.id, i + 1]));
const before = positions('before');
const after = positions('after');
const movement = matched.map(row => Math.abs(before.get(row.id) - after.get(row.id))).sort((a, b) => a - b);
const positiveOnly = [1, 3, 10, 100, 1000, 10000].map(n => {
  const score = computeProviderVerdict({ steamPositiveCount: n, steamTotalCount: n,
    rawgRating: null, rawgCount: null, igdbRating: null, metacritic: null });
  return { n, wilson: score.communityScore, verdict: score.verdictScore,
    uniformBetaPosteriorMean: Math.round(100 * (n + 1) / (n + 2)) };
});
console.log(JSON.stringify({ snapshot: snapshot.length, reviewedSoftware: snapshot.filter(isReviewedSoftware).length,
  eligible: scores.length, reproduced: matched.length, dual: matched.filter(row => row.dual).length,
  scoreChanges: matched.filter(row => row.before !== row.after).length,
  labelChanges: matched.filter(row => row.labelChanged).length,
  moved: movement.filter(Boolean).length, p95AbsoluteMovement: movement[Math.floor(movement.length * 0.95)],
  top100Replacements: matched.filter(row => before.get(row.id) <= 100 && after.get(row.id) > 100).length,
  positiveOnly }, null, 2));
