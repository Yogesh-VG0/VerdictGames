import { matchesPurchaserOwner, reviewedPurchaserApp } from './document-contract';
import { unstable_cache } from 'next/cache';
import { fetchSteamReviews } from '@/lib/external/steam-reviews-api.mjs';
import { parseSteamReviewSummary, steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';

type Identity = { id:string;slug:string;steam_app_id?:number|null };
export async function collectPurchaserSummary(appId:number, send:typeof fetch=fetch) {
  if (!reviewedPurchaserApp(appId)) throw new Error('Unreviewed Steam identity');
  const response=await fetchSteamReviews(appId, {languages:['all'],limit:1,
    fetchOptions:{signal:AbortSignal.timeout(1800),cache:'no-store'}}, send);
  const summary=parseSteamReviewSummary(response.query_summary);
  if (!summary || !summary.total) throw new Error('Invalid Steam purchaser evidence');
  return {...summary,appId,observedAt:Date.now()};
}

// Persist only aggregate counters. Throwing during revalidation retains the
// last good observation. Never expose evidence older than two refresh periods.
const read = unstable_cache((id:number)=>collectPurchaserSummary(id),
  ['steam-purchasers-all-v1'],{revalidate:43200});
export async function purchaserSummary(row:Identity, get=read, refresh=collectPurchaserSummary) {
  const id=row.steam_app_id;
  if (!id || !matchesPurchaserOwner(id, row.id, row.slug)) return;
  try {
    const summary=steamReviewSummaryForApp(await get(id),id);
    if (!summary) return;
    if (Date.now()-summary.observedAt<=86400000) return summary;
    // A quiet page can outlive the cached evidence. The cache then returns the
    // expired value once while it refreshes, and that omission would be stored
    // with the page for an hour. Make one bounded read instead.
    return steamReviewSummaryForApp(await refresh(id),id) ?? undefined;
  } catch {
    // An unavailable provider must not close the game page.
  }
}
