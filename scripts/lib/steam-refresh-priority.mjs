import { ownedRotationCandidate } from './vercel-rotation-source.mjs';

// Called only after checkRotationSource has admitted the pinned exclusions.
// Queue evidence nominates an identity, never a score. The normal full refresh
// must obtain new provider observations and perform its own lease and commit.
export async function steamRefreshPriority(sql, priority, {excluded, batchLimit, rotation}) {
  if (!rotation?.fullOnly || !excluded?.length || !Number.isInteger(batchLimit) || batchLimit <= 120)
    return priority;
  if (excluded.length !== 7 || new Set(excluded).size !== 7) throw Error('Unexpected rotation exclusions');
  const limit = Math.min(4, batchLimit - 120);
  const candidates = await sql`
    SELECT g.id, g.title, g.igdb_id, g.last_enriched_at, false AS unmapped
    FROM catalogue_score_maintenance.queue q
    JOIN public.games g ON g.id=q.game_id
    LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
    WHERE q.status='prepared' AND q.lease_id IS NULL AND q.lease_until IS NULL
      AND q.expires_at>statement_timestamp()
      AND q.observation->>'sourceRevision'=g.updated_at::text
      AND q.observation->>'id'=g.id::text AND q.observation->>'canonicalSlug'=g.slug
      AND q.observation->>'appId'=g.steam_app_id::text
      AND q.observation#>>'{observation,provider}'='steam'
      AND g.id <> ALL(${excluded}::uuid[])
      AND g.is_adult IS FALSE AND g.is_provisional IS NOT TRUE AND g.manual_score IS NULL
      AND g.release_date<=current_date AND g.is_refreshing IS FALSE
      AND g.rawg_id>0 AND g.igdb_id>0 AND g.steam_app_id>0
      AND g.steam_total_count>0 AND g.review_count>0 AND g.steam_total_count<>g.review_count
      AND g.steam_positive_count BETWEEN 0 AND LEAST(g.steam_total_count,g.review_count)
      AND (s.game_id IS NULL OR s.failures=0 OR s.next_attempt_at<=statement_timestamp())
      ${ownedRotationCandidate(sql, true)}
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.steam_app_id=g.steam_app_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.igdb_id=g.igdb_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.rawg_id=g.rawg_id AND o.id<>g.id)
    ORDER BY q.expires_at, q.game_id LIMIT ${limit}`;
  if (!candidates.length) return priority;

  const selected = new Set(candidates.map(row => row.id));
  return [...candidates, ...priority.filter(row => !selected.has(row.id))].slice(0, limit);
}
