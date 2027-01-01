import { getServerSupabase } from '@/lib/supabase/server';

type Counts = { source:number; igdb_rating_count?:number; igdb_critic_count?:number };
export type RatingCounts = Map<string, Counts>;

export function matchingCounts(saved:RatingCounts, row:{id:string; igdb_id?:number|null}) {
  const entry = saved.get(row.id);
  if (!entry || entry.source !== row.igdb_id) return {};
  return {igdb_rating_count:entry.igdb_rating_count,igdb_critic_count:entry.igdb_critic_count};
}

// Called only on index rebuild. Discard partial reads so a single page of
// results never gets a different ranking policy from the rest.
export async function savedRatingCounts():Promise<RatingCounts> {
  const counts:RatingCounts = new Map();
  const signal = AbortSignal.timeout(8000);
  try {
    for (let cursor = 'rating:'; counts.size <= 40000;) {
      const {data,error} = await getServerSupabase().from('discovery_groups')
        .select('key,payload').gt('key',cursor).lt('key','rating;').order('key').limit(1000).abortSignal(signal);
      if (error || !data) throw new Error('Missing counts');
      for (const row of data) {
        const entry = row.payload as Counts;
        if (!row.key.startsWith('rating:') || row.key <= cursor || !Number.isSafeInteger(entry?.source) ||
          [entry.igdb_rating_count,entry.igdb_critic_count].some(v=>v!==undefined && (!Number.isSafeInteger(v) || v<0))) {
          throw new Error('Invalid counts');
        }
        counts.set(row.key.slice(7),entry);
        cursor = row.key;
      }
      if (data.length < 1000) return counts;
    }
  } catch { console.warn('[Discovery] Saved rating counts unavailable. Using reviewed evidence.'); }
  return new Map();
}
