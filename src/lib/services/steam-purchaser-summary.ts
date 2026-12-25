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
  [6020,['0464b8b4-304b-4534-80e2-b2c40d535d54','star-wars-jedi-knight-jedi-academy']],
  [6510,['00f3ba70-4ae5-4794-9c4b-b19ac9efe08f','lost-planet-extreme-condition']],
  [241930,['01fef245-3fbc-4c32-a9e7-dbeaf7feb6f4','middle-earth-shadow-of-mordor']],
  [355050,['0219a164-63eb-4192-b733-577840df3f35','sky-force-anniversary']],
  [582160,['00d22195-eb2e-4449-b3ab-9d5a5f15304b','assassins-creed-origins']],
  [600090,['0072d618-6610-491f-9a75-85ee9ee6c174','the-coma-recut']],
  [1097150,['01eec4e0-f16c-4e0c-bc84-0d98702d1a0a','fall-guys-ultimate-knockout']],
  [1384160,['00275937-b1da-4905-8c03-7546b289f68e','guilty-gear-strive']],
  [1716740,['003aef55-31d9-4e54-a661-b765ca9b31dc','starfield']],
  [3354750,['01d9f3ae-1628-4a88-9b63-5f9d0d9586bc','skate']],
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
export async function purchaserSummary(row:Identity, get=read, refresh=collectPurchaserSummary) {
  const id=row.steam_app_id;
  const owner=id && reviewed.get(id);
  if (!id || !owner || owner[0]!==row.id || owner[1]!==row.slug) return;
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
