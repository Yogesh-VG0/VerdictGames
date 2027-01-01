import { savedChartTypes } from './saved-chart-types';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';
import { reviewedSpelling } from '../utils/catalogue-spelling.mjs';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { createHash } from 'node:crypto';
import { visibilityExclusions } from '../catalogue-admission';
import { unstable_cache } from 'next/cache';
import { getPublicSupabase } from '@/lib/supabase/public';
import { correctedScoreIds } from '@/lib/utils/reviewed-igdb-identity.mjs';
import { chartPostings } from '../../../ops/catalogue/database/discovery-charts.mjs';
import { catalogueProjection } from './catalogue-projection';

export function checkedExclusions(raw:string) {
  const ids = raw.split(',').sort();
  if (new Set(ids).size !== 7 || ids.length !== 7 ||
      createHash('sha256').update(JSON.stringify(ids)).digest('hex') !== visibilityExclusions)
    throw new Error('Discovery visibility binding changed');
  return ids;
}

// Read one global prefix, regardless of platform or page. Every unreviewed
// row after it is below the cutoff in the exact order used by chartPostings.
export const rankColumns = [
  'id','slug','title','description','tags','genres','is_adult','cover_image','platforms',
  'explore_primary_safe','explore_early_access','is_provisional','is_featured_manual',
  'verdict_score','verdict_label','review_count','release_status','release_date',
  'steam_app_id','steam_total_count','igdb_id','igdb_rating','rawg_id','rawg_rating',
  'rawg_metacritic','critic_score','score_source','community_score','developer','publisher',
].join(',');
const ranked = catalogueProjection(rankColumns);

type Candidate = { steam_app_id?:number|null; id:string; slug:string; verdict_score:number; review_count:number };
type Rank = { id:string; slug:string; rank:number; platforms:string[] };

export function rankCohort(prefix: Candidate[], corrections: Candidate[], day:string, homeOnly=false, savedTypes = new Map()) {
  const rows = new Map<string, Candidate>();
  for (const [i, row] of prefix.entries()) {
    const prior = prefix[i-1];
    if (rows.has(row.id) || !Number.isFinite(row.verdict_score) || !Number.isSafeInteger(row.review_count) ||
        (prior && (prior.verdict_score < row.verdict_score || (prior.verdict_score === row.verdict_score &&
          (prior.review_count < row.review_count || (prior.review_count === row.review_count && prior.id >= row.id))))))
      throw new Error('Unstable ranking order');
    rows.set(row.id, row);
  }
  for (const row of corrections) {
    if (!correctedScoreIds.includes(row.id) || rows.has(row.id)) throw new Error('Invalid rank supplement');
    rows.set(row.id, row);
  }
  // Highest score keeps editions. Only Verdict 250 pools them.
  const highest: Array<{id:string;slug:string;position:number}> = [];
  const ranks: Rank[] = [];
  for (const [id, entries] of chartPostings([...rows.values()].filter(row => !reviewedSpelling(row) && !isLegacySharedSteamListing(row.slug,row.steam_app_id)), { day, savedTypes })) {
    const score = entries.find(([, key]:unknown[]) => key === 'highest-rated');
    if (score) highest.push({id,slug:rows.get(id)!.slug,position:score[2]});
    const entry = entries.find(([, key]:unknown[]) => key === 'verdict-250');
    if (!entry) continue;
    const platforms = entries.flatMap(([, key]:[string,string]) =>
      key.startsWith('verdict-250-') ? [key.slice('verdict-250-'.length)] : []);
    ranks.push({ id, slug:rows.get(id)!.slug, rank:entry[2], platforms });
  }
  ranks.sort((a,b) => a.rank - b.rank);
  if (!homeOnly && (ranks.length !== 250 || new Set(ranks.map(r => r.slug)).size !== 250 ||
      ranks.some((r,i) => r.rank !== i+1 || !r.slug))) throw new Error('Incomplete public ranking');
  const home = highest.sort((a,b)=>a.position-b.position).slice(0,25).map(({id,slug})=>({id,slug}));
  if (home.length !== 25 || new Set(home.map(row=>row.slug)).size !== 25 || home.some(row=>!row.slug))
    throw new Error('Incomplete Home score chart');
  return {ranks,home};
}

export function rankPrefix(prefix: Candidate[], corrections: Candidate[], day:string): Rank[] {
  return rankCohort(prefix,corrections,day).ranks;
}

// A transient stall on one anonymous read must not replay the other read.
// Never retry database errors, incomplete results, or runtime requests.
export async function readRankPair<T extends {error: {message:string;code:string} | null}>(
  homeOnly:boolean, reads: [(signal:AbortSignal)=>PromiseLike<T>,(signal:AbortSignal)=>PromiseLike<T>],
) {
  const signal = AbortSignal.timeout(6000);
  const results: T[] = await Promise.all(reads.map(read => read(signal)));
  // The public transport has a shorter deadline than the shared rank signal.
  if (homeOnly && process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
    const index = results.findIndex(result => result.error);
    if (index >= 0 && !results[1-index].error) {
      const error = results[index].error;
      if (error?.code === '' && error.message.startsWith('TimeoutError:')) {
        console.warn('[Home] Retrying one timed out rank read', index === 0 ? 'prefix' : 'supplement');
        results[index] = await reads[index](AbortSignal.timeout(3000));
      }
    }
  }
  return results;
}

// Keep the last complete ranking eligible for ISR across UTC midnight.
// Evaluate release dates against the current day on each regeneration.
const ranking = unstable_cache(async (denied:string[],homeOnly=false) => {
  const day = new Date().toISOString().slice(0,10);
  const db = getPublicSupabase();
  const query = () => db.from('games').select(ranked.select).filter('explore_primary_safe','eq',true).gte('review_count',100)
    .not('id','in','('+denied.join(',')+')');
  // Match the database's DESC NULLS LAST index. The shorter Home window
  // must still prove a complete first page after eligibility filtering.
  // Read disjoint cohorts concurrently. The five reviewed corrections
  // may move above the ordinary score cutoff in either direction.
  const [prefix, extra] = await readRankPair(homeOnly, [
    signal => query().not('id','in','('+correctedScoreIds.join(',')+')')
      .gt('verdict_score',0).lte('verdict_score',100)
      .order('verdict_score',{ascending:false,nullsFirst:false}).order('review_count',{ascending:false}).order('id')
      .limit(homeOnly ? 75 : 400).abortSignal(signal),
    signal => query().in('id',correctedScoreIds).abortSignal(signal),
  ]);
  if (prefix.error) throw prefix.error;
  if (extra.error) throw extra.error;
  const candidates = ranked.decode<Candidate>(prefix.data);
  const corrections = ranked.decode<Candidate>(extra.data);
  if ([...candidates,...corrections].some(row => denied.includes(row.id)))
    throw new Error('Ranking visibility drift');
  return rankCohort(candidates, corrections, day,homeOnly,await savedChartTypes());
}, ['public-verdict-ranks-v4', visibilityExclusions], { revalidate:300, tags:['public-search'] });

export async function publicVerdictRanks(platform:string, page:number, size:number) {
  if (!Number.isInteger(size) || size < 1 || size > 40 || !Number.isSafeInteger(page) || page < 1)
    throw new Error('Invalid ranking window');
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  const global = process.env.VERDICT_SUPABASE_DISCOVERY==='1'
    ? await (await import('./public-discovery')).rankedLeaders()
    : (await ranking(denied)).ranks;
  const scoped = platform ? global.filter(row => row.platforms.includes(platform)) : global;
  // No page lease. This bounds only the current request's hydration of
  // public cards. The proxy independently verifies visibility on each visit.
  return { items:scoped.slice((page-1)*size,page*size), total:scoped.length, expiresAt:Date.now()+12000 };
}

export async function homeScorePrefix() {
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  if(process.env.VERDICT_SUPABASE_DISCOVERY==='1')
    return (await (await import('./public-discovery')).rankedLeaders()).slice(0,25);
  return (await ranking(denied,true)).home;
}
