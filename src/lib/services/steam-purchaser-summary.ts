import { readPurchaserCounters } from '@/lib/external/collect-purchasers.mjs';
import { unstable_cache } from 'next/cache';
import { steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';
import { matchesPurchaserOwner, reviewedPurchaserApp } from './document-contract';

type Identity = { id:string;slug:string;steam_app_id?:number|null };
export async function collectPurchaserSummary(appId:number, send:typeof fetch=fetch) {
  if (!reviewedPurchaserApp(appId)) throw new Error('Unreviewed Steam identity');
  return readPurchaserCounters(appId, send);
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
