import { unstable_cache } from 'next/cache';
import { fetchSteamReviews } from '@/lib/external/steam-reviews-api.mjs';
import { parseSteamReviewSummary, steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';

// Only reviewed single-owner identities may trigger a provider read. Neither
// request arguments nor catalogue-wide listings can expand this cache.
const reviewed = new Map<number, [string,string]>([
  [933110,['7ccd3c11-2d98-482d-a313-09827119f2fc','age-of-empires-iii-definitive-edition']],
  [413410,['0170998d-c00e-46a5-92f3-351462704b4b','danganronpa-trigger-happy-havoc']],
  [593280,['022627ee-3c77-4978-8860-cfc5774495b4','cat-quest']],
  [1809540,['00c6664f-1ae1-4261-809c-6f775a10bd93','nine-sols']],
]);

type Identity = { id:string;slug:string;steam_app_id?:number|null };
export async function collectPurchaserSummary(appId:number, send:typeof fetch=fetch) {
  if (!reviewed.has(appId)) throw new Error('Unreviewed Steam identity');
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
export async function purchaserSummary(row:Identity, get=read) {
  const id=row.steam_app_id;
  const owner=id && reviewed.get(id);
  if (!id || !owner || owner[0]!==row.id || owner[1]!==row.slug) return;
  try {
    const summary=steamReviewSummaryForApp(await get(id),id);
    if (summary && Date.now()-summary.observedAt<=86400000) return summary;
  } catch {
    // An unavailable provider must not close the game page.
  }
}
