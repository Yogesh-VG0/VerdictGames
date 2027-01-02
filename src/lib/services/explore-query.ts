import { compactPublicCache } from './compact-public-cache';
import { getPublicSupabase } from '@/lib/supabase/public';
import type { GameRow } from '@/lib/supabase/types';
import type { ExploreSort, RawgListType } from '@/lib/api';

export interface CataloguePage {
  count: number;
  fetchedAt: string;
  rows: (GameRow & { ranking_score: number; rank: number | null })[];
}
class MissingCatalogueQuery extends Error {}
let missingUntil = 0;

async function query(type:RawgListType, year:number, genre:string, platform:string, sort:ExploreSort, page:number, pageSize:number, day:string, remaining?:AbortSignal):Promise<CataloguePage> {
  const started=performance.now();
  const signal=remaining??AbortSignal.timeout(type==='genre' && sort==='default' ? 1600 : 5000);
  const args = {
    p_type:type,p_year:year,p_genre:genre,p_platform:platform,p_sort:sort,p_page:page,p_page_size:pageSize,p_day:day,
  };
  const request = () => getPublicSupabase().rpc('explore_catalogue_page', args).abortSignal(signal);
  let result = await request();
  const resetCause = /\b(ECONNRESET|UND_ERR_SOCKET)\b/.exec(result.error?.details || '')?.[1];
  // A reset pooled connection can fail before this read reaches PostgreSQL.
  // Retry this fixed, read-only RPC once, within the original shared deadline.
  // Slow failures, database errors and an expired caller budget must not retry.
  if (result.error && !result.error.code && !signal.aborted && resetCause
    && /^(TypeError|FetchError):/.test(result.error.message || '')
    && performance.now() - started <= 250) {
    console.warn('[Explore] Retrying early connection reset', {
      cause: resetCause, type, page, pageSize, elapsedMs: Math.round(performance.now() - started),
    });
    result = await request();
  }
  const { data, error } = result;
  if (error) {
    // PostgREST's missing-RPC code is specific. SQLSTATE 42883 can instead
    // mean a helper inside an installed function failed; never fan out then.
    if (error.code === 'PGRST202') throw new MissingCatalogueQuery();
    // The SDK uses an empty code for fetch failures. Distinguish those from
    // PostgreSQL failures without logging raw URLs, headers, messages or stacks.
    const errorType=/^(TimeoutError|AbortError|TypeError|FetchError|Error):/.exec(error.message || '')?.[1] || 'unknown';
    const cause=/\b(ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT)\b/.exec(error.details || '')?.[1] || null;
    const code=/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(error.code || '') ? error.code : 'TRANSPORT';
    console.warn('[Explore] SQL request failed',{
      category:signal.aborted || errorType==='TimeoutError' ? 'timeout' : code==='TRANSPORT' ? 'network' : 'database',
      code,errorType,cause,aborted:signal.aborted,elapsedMs:Math.round(performance.now()-started),type,page,pageSize,
    });
    // An outage must not fan out into 20+ fallback reads.
    if (type==='genre' && sort==='default' && signal.aborted) throw signal.reason;
    throw error;
  }
  const value=data as unknown as CataloguePage;
  if (!value || !Number.isSafeInteger(value.count) || value.count<0 || !Number.isFinite(Date.parse(value.fetchedAt))
    || !Array.isArray(value.rows)
    || value.rows.length !== Math.min(pageSize, Math.max(0, value.count - (page - 1) * pageSize))
    || value.rows.some(row=>!row || typeof row.slug!=='string' || !row.slug.trim() || typeof row.title!=='string' || !row.title.trim()
      || !Number.isFinite(row.ranking_score)
      || type==='all-time' && (!Number.isInteger(row.rank) || row.rank!<1 || row.rank!>250))
    || new Set(value.rows.map(row => row.slug)).size !== value.rows.length) {
    throw new Error('Invalid catalogue query response');
  }
  return value;
}

// Cache only the small, common first three pages. Filter/sort/page-size
// permutations use the bounded SQL read and existing public CDN cache instead
// of multiplying framework cache entries or retaining whole catalogues.
const pendingPages = new Map<string, Promise<CataloguePage>>();

function readSharedPage(...args: Parameters<typeof query>): Promise<CataloguePage> {
  const key = JSON.stringify(args);
  const pending = pendingPages.get(key);
  if (pending) return pending;
  // Track only bounded in-flight work. Deep or filtered public reads retain
  // their existing cache policy and settled failures never become entries.
  if (pendingPages.size >= 24) return query(...args);
  const read = query(...args).finally(() => pendingPages.delete(key));
  pendingPages.set(key, read);
  return read;
}

// Next includes the callback source in its key. The page and route builds
// can minify it differently, so bind to use their shared native representation.
const cached = compactPublicCache(readSharedPage.bind(null),['public-explore-sql-v4'],{revalidate:300,tags:['public-explore']});
// The broadest genre results change slowly. Retain a successful public page
// longer instead of rebuilding the same ranking every five minutes.
// Only the 24 checked identities belong in the cache key. The complete
// discovery index is read outside unstable_cache, which bypasses nested reads.
async function loadWidePage(day:string,page:number,proof:import('./saved-genre').ActionProof) {
  const signal=AbortSignal.timeout(1600);
  const saved=await (await import('./saved-genre')).hydrateActionRanking(day,proof,signal);
  if(saved)return saved;
  signal.throwIfAborted();
  throw new Error('Action ranking changed during verification');
}
const rankedPage=compactPublicCache(loadWidePage.bind(null),['public-explore-wide-ranked-v2'],{revalidate:1800,tags:['public-explore']});
const wideGenre = compactPublicCache(readSharedPage.bind(null),['public-explore-wide-v1'],{revalidate:1800,tags:['public-explore']});
export async function readCataloguePage(type:RawgListType, year:number, genre:string, platform:string, sort:ExploreSort, page:number, pageSize:number, day:string):Promise<CataloguePage|null> {
  try {
    const currentYear=Number(day.slice(0,4));
    const commonYear=type!=='popular-in-year' || year>=currentYear-2 && year<=currentYear;
    const read=commonYear && page<=3 && pageSize===24 && platform==='' && (sort==='default' || type==='popular-in-year' && sort==='rating') ? (type==='genre' && genre==='Action' ? wideGenre : cached) : readSharedPage;
    if (type==='genre' && genre==='Action' && platform==='' && sort==='default' && pageSize===24 &&
        process.env.VERDICT_SUPABASE_DISCOVERY==='1' &&
        (await import('./homepage-isr')).verifiedVercelHome()) {
      const {savedActionProof}=await import('./saved-genre');
      const proof=await savedActionProof(day,page).catch(async error=>{
        const {unstable_rethrow}=await import('next/navigation');
        unstable_rethrow(error);
        return null;
      });
      // Keep long-tail pages out of the shared cache.
      if(!proof) throw new Error('Current Action ranking unavailable');
      // Never re-cache a snapshot and extend its original visibility window.
      if(proof.fresh)return await loadWidePage(day,page,proof);
      return await (page<=3 ? rankedPage : loadWidePage)(day,page,proof);
    }
    if (Date.now()<missingUntil) return null;
    return await read(type,type==='popular-in-year'?year:0,type==='genre'?genre:'',platform,sort,page,pageSize,day);
  } catch (error) {
    if (!(error instanceof MissingCatalogueQuery)) throw error;
    // Compatibility with the currently deployed schema, until the additive
    // function is explicitly approved/applied. Never cache an outage as absence.
    missingUntil=Date.now()+60_000;
    return null;
  }
}
