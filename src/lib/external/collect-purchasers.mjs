import {fetchSteamReviews} from './steam-reviews-api.mjs';
import {parseSteamReviewSummary} from './steam-review-summary.mjs';

// Callers must first admit the reviewed identity and provider budget.
export async function readPurchaserCounters(appId, send=fetch) {
  const response=await fetchSteamReviews(appId, {languages:['all'],limit:1,
    fetchOptions:{signal:AbortSignal.timeout(1800),cache:'no-store'}}, send);
  const summary=parseSteamReviewSummary(response.query_summary);
  if (!summary || !summary.total) throw new Error('Invalid Steam purchaser evidence');
  return {...summary,appId,observedAt:Date.now()};
}
