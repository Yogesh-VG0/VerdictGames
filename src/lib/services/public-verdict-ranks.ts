import { createHash } from 'node:crypto';
import { visibilityExclusions } from '../catalogue-admission';
import { unstable_cache } from 'next/cache';
import { getPublicSupabase } from '@/lib/supabase/public';
import { correctedScoreIds } from '@/lib/utils/reviewed-igdb-identity.mjs';
import { chartPostings } from '../../../ops/catalogue/database/discovery-charts.mjs';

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

type Candidate = { id:string; slug:string; verdict_score:number; review_count:number };
type Rank = { id:string; slug:string; rank:number; platforms:string[] };

export function rankPrefix(prefix: Candidate[], corrections: Candidate[], day:string): Rank[] {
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
  const ranks: Rank[] = [];
  for (const [id, entries] of chartPostings([...rows.values()], { day })) {
    const entry = entries.find(([, key]:unknown[]) => key === 'verdict-250');
    if (!entry) continue;
    const platforms = entries.flatMap(([, key]:[string,string]) =>
      key.startsWith('verdict-250-') ? [key.slice('verdict-250-'.length)] : []);
    ranks.push({ id, slug:rows.get(id)!.slug, rank:entry[2], platforms });
  }
  ranks.sort((a,b) => a.rank - b.rank);
  if (ranks.length !== 250 || new Set(ranks.map(r => r.slug)).size !== 250 ||
      ranks.some((r,i) => r.rank !== i+1 || !r.slug)) throw new Error('Incomplete public ranking');
  return ranks;
}

// Keep the last complete ranking eligible for ISR across UTC midnight.
// Evaluate release dates against the current day on each regeneration.
const ranking = unstable_cache(async (denied:string[]) => {
  const day = new Date().toISOString().slice(0,10);
  const db = getPublicSupabase();
  const signal = AbortSignal.timeout(6000);
  const query = () => db.from('games').select(rankColumns).filter('explore_primary_safe','eq',true).gte('review_count',100)
    .not('id','in','('+denied.join(',')+')');
  // Read disjoint cohorts concurrently. The five reviewed corrections
  // may move above the ordinary score cutoff in either direction.
  const [prefix, extra] = await Promise.all([
    query().not('id','in','('+correctedScoreIds.join(',')+')')
      .gt('verdict_score',0).lte('verdict_score',100)
      .order('verdict_score',{ascending:false}).order('review_count',{ascending:false}).order('id')
      .limit(400).abortSignal(signal),
    query().in('id',correctedScoreIds).abortSignal(signal),
  ]);
  if (prefix.error) throw prefix.error;
  if (extra.error) throw extra.error;
  const candidates = prefix.data as unknown as Candidate[];
  const corrections = extra.data as unknown as Candidate[];
  if ([...candidates,...corrections].some(row => denied.includes(row.id)))
    throw new Error('Ranking visibility drift');
  return rankPrefix(candidates, corrections, day);
}, ['public-verdict-ranks-v2', visibilityExclusions], { revalidate:300, tags:['public-search'] });

export async function publicVerdictRanks(platform:string, page:number, size:number) {
  if (!Number.isInteger(size) || size < 1 || size > 40 || !Number.isSafeInteger(page) || page < 1)
    throw new Error('Invalid ranking window');
  const denied = checkedExclusions(process.env.VERDICT_DISCOVERY_EXCLUSIONS ?? '');
  const global = await ranking(denied);
  const scoped = platform ? global.filter(row => row.platforms.includes(platform)) : global;
  // No page lease. This bounds only the current request's hydration of
  // public cards. The proxy independently verifies visibility on each visit.
  return { items:scoped.slice((page-1)*size,page*size), total:scoped.length, expiresAt:Date.now()+12000 };
}
