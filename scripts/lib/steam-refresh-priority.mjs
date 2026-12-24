import { legacySharedSteamKeys } from '../../src/lib/utils/steam-identity.mjs';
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
  // The normal queue covers inconsistent denominators. Two reviewed Steam
  // observations found matching but stale counts. Never import their scores.
  // These exact revisions expire before the underlying observations do.
  const nominations = await reviewedSteamNominations(sql, excluded);
  const reviewed = new Set(nominations.map(row => row.id));
  const ordered = [...nominations,...candidates.filter(row => !reviewed.has(row.id))].slice(0,limit);

  // The one-pass evidence queue cannot see a new discrepancy after its
  // checkpoint has passed. Keep reviewed work first and reserve at least two
  // of four places for that work or urgent launches during normal operation.
  const remaining = Math.min(2,limit-ordered.length);
  if (remaining>0) ordered.push(...await overdueSteamDiscrepancies(sql, excluded, remaining));
  if (!ordered.length) return priority;
  const selected = new Set(ordered.map(row => row.id));
  return [...ordered, ...priority.filter(row => !selected.has(row.id))].slice(0, limit);
}

export async function reviewedSteamNominations(sql, excluded, now = Date.now()) {
  if (!(now >= Date.parse('2026-12-23T16:58:00Z') && now < Date.parse('2026-12-25T16:30:00Z'))) return [];
  if (excluded.length !== 7 || new Set(excluded).size !== 7) throw Error('Unexpected rotation exclusions');
  return sql`
    WITH observed(id, slug, app, rawg, igdb, positives, total, revision) AS (VALUES
      ('c0e2524e-712a-4455-bbfe-21fb58ef9423'::uuid,'borderlands-3',397540,58617,19164,131049,161903,'2026-12-23 05:14:38.374544+00'::timestamptz),
      ('1dd9ef7e-3348-42f6-abcb-cacee60e2684'::uuid,'going-medieval',1029780,295080,115555,18154,20314,'2026-12-22 09:14:44.786632+00'::timestamptz)
    )
    SELECT g.id,g.title,g.igdb_id,g.last_enriched_at,false AS unmapped
    FROM observed a JOIN public.games g ON g.id=a.id
    LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
    WHERE statement_timestamp() BETWEEN '2026-12-23 16:58Z' AND '2026-12-25 16:30Z'
      AND g.id <> ALL(${excluded}::uuid[]) AND g.updated_at=a.revision
      AND (g.slug,g.steam_app_id,g.rawg_id,g.igdb_id)=(a.slug,a.app,a.rawg,a.igdb)
      AND (g.steam_positive_count,g.steam_total_count,g.review_count)=(a.positives,a.total,a.total)
      AND g.is_adult IS FALSE AND g.is_provisional IS FALSE AND g.manual_score IS NULL
      AND g.release_date<=current_date AND g.is_refreshing IS FALSE AND g.score_source='steam'
      AND g.last_enriched_at<now()-interval '45 days'
      AND (s.game_id IS NULL OR s.next_attempt_at<=statement_timestamp())
      ${ownedRotationCandidate(sql,true)}
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.steam_app_id=g.steam_app_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.igdb_id=g.igdb_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.rawg_id=g.rawg_id AND o.id<>g.id)
    ORDER BY g.id LIMIT 2`;
}

// One bounded ID range per existing UTC morning/evening slot. Start at zero
// on each 40-day pass so wrapping cannot leave the lowest UUIDs unexamined.
// The 192-row cap gives headroom over the current ~105 games per range.
// Avoid a second full scan or mutable checkpoint. This nominates only,
// without consuming a provider call, changing counters or marking freshness.
export async function overdueSteamDiscrepancies(sql,excluded,limit,now=Date.now()) {
  if (!Number.isSafeInteger(now) || now<0 || !Number.isInteger(limit) || limit<1 || limit>2 ||
      excluded.length!==7 || new Set(excluded).size!==7) throw Error('Unexpected Steam discrepancy scope');
  const prefix=Math.floor((Math.floor(now/43_200_000)%80)*65536/80);
  const start=prefix.toString(16).padStart(4,'0')+'0000-0000-0000-0000-000000000000';
  return sql`
    WITH steam_window AS MATERIALIZED (
      SELECT id,slug,title,steam_app_id,rawg_id,igdb_id,last_enriched_at,score_source,
        steam_positive_count,steam_total_count,review_count,is_adult,is_provisional,
        manual_score,is_refreshing,release_date,release_status
      FROM public.games WHERE id>=${start}::uuid ORDER BY id LIMIT 192
    )
    SELECT g.id,g.title,g.igdb_id,g.last_enriched_at,false AS unmapped
    FROM steam_window g
    LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
    WHERE g.id <> ALL(${excluded}::uuid[])
      AND g.is_adult IS FALSE AND g.is_provisional IS FALSE AND g.manual_score IS NULL
      AND g.release_date<=current_date AND g.is_refreshing IS FALSE AND g.score_source='steam'
      AND (g.release_status IS NULL OR g.release_status IN ('released','full_release','full-release'))
      AND g.igdb_id>0 AND g.rawg_id>0 AND g.steam_app_id>0
      AND (g.slug||':'||g.steam_app_id::text) <> ALL(${legacySharedSteamKeys}::text[])
      AND g.steam_total_count>0 AND g.review_count>0 AND g.steam_total_count<>g.review_count
      AND g.steam_positive_count BETWEEN 0 AND LEAST(g.steam_total_count,g.review_count)
      AND (g.last_enriched_at IS NULL OR g.last_enriched_at<now()-interval '45 days')
      AND (s.game_id IS NULL OR s.next_attempt_at<=statement_timestamp())
      AND NOT EXISTS (SELECT FROM catalogue_score_maintenance.queue q WHERE q.game_id=g.id)
      ${ownedRotationCandidate(sql,true)}
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.steam_app_id=g.steam_app_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.igdb_id=g.igdb_id AND o.id<>g.id)
      AND NOT EXISTS (SELECT FROM public.games o WHERE o.rawg_id=g.rawg_id AND o.id<>g.id)
    ORDER BY g.last_enriched_at NULLS FIRST,g.id LIMIT ${limit}`;
}
