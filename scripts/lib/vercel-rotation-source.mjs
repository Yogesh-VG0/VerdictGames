import { createHash } from 'node:crypto';
import { observeVercel } from '../observe-vercel.mjs';
import { vercelRotation } from '../../ops/maintenance-cron/vercel-rotation.mjs';


// Pinned independently of deployment credentials. A withdrawal epoch change
// requires reviewing the excluded cohort before another maintenance run.
const excludedDigest='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';

export async function checkRotationSource(sql, rotation, env=process.env) {
  if (!env.VERDICT_VERCEL_HOME_CHUNK && !env.CATALOGUE_VERCEL_ROTATION) return [];
  const ids=(env.VERDICT_DISCOVERY_EXCLUSIONS ?? '').split(',').sort();
  if (process.env.CATALOGUE_SOURCE_MUTATION_GUARD!=='1' || !vercelRotation(env) || !rotation?.fullOnly || env.IGDB_METADATA_ROTATION==='repair' ||
      ids.length!==7 || new Set(ids).size!==7 ||
      createHash('sha256').update(JSON.stringify(ids)).digest('hex')!==excludedDigest)
    throw Error('Vercel maintenance admission failed');

  assertRotationGuards(await readRotationGuards(sql));
  const observation=await observeVercel({chunk:env.VERDICT_VERCEL_HOME_CHUNK,policy:env.CATALOGUE_PAIR_POLICY_ENABLED});
  console.log('Verified enrichment origin '+JSON.stringify(observation));
  return ids;
}

// Both writers must verify the same live membership. Bind a scalar digest,
// avoiding JSONB re-encoding of a pre-serialized array by postgres.js.
export async function readRotationGuards(sql) {
  return await sql.begin('read only',async tx=>{
    await tx`SET LOCAL statement_timeout='1200ms'`;
    return tx`SELECT tgname,tgenabled,current_user AS actor,session_user AS login,
      catalogue_mutation.software_freeze_valid() AS frozen,
      (SELECT count(*)=7 AND encode(sha256(convert_to(
         '[' || string_agg(to_json(w.game_id)::text, ',' ORDER BY w.game_id) || ']', 'UTF8')), 'hex')
         = ${excludedDigest}::text FROM catalogue_mutation.scoped_withdrawal w) AS exclusions_match,
      (SELECT encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
        FROM pg_proc WHERE oid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure) AS guard
      FROM pg_catalog.pg_trigger
      WHERE tgrelid='public.games'::regclass AND NOT tgisinternal`;
  });
}

const expected = {
  A:['scoped_publication_games_membership','scoped_publication_games_update'],
  O:['claim_game_provider_ids','refresh_explore_inputs','set_games_updated_at','steam_player_mirror_receipt','zzz_refresh_explore_classification'],
  D:['catalogue_capture_change','catalogue_capture_game_update','dirty_projected_games_membership','dirty_projected_games_update','dirty_truncate_games'],
};

export function assertRotationGuards(rows) {
  const required = new Set(Object.entries(expected).flatMap(([mode,names])=>names.map(name=>mode+':'+name)));
  for(const row of rows) {
    if(!required.delete(row.tgenabled+':'+row.tgname) || row.frozen!==true || row.exclusions_match!==true ||
       row.actor!=='postgres' || row.login!=='postgres' ||
       row.guard!=='ed245efe97734f3fab7fa0e60418582d5fbce91b000030c2bb22d84d19993a4b')
      throw Error('Unexpected Vercel rotation guard');
  }
  if(required.size) throw Error('Missing Vercel rotation guard');
}

// Only call from a transaction. Postgres resets all three settings at commit or rollback.
export async function bindRotationLease(tx,id,lease,env=process.env) {
  if (!env.VERDICT_VERCEL_HOME_CHUNK && !env.CATALOGUE_VERCEL_ROTATION) return;
  const ids=(env.VERDICT_DISCOVERY_EXCLUSIONS ?? '').split(',').sort();
  const exclusions=JSON.stringify(ids);
  if (!vercelRotation(env) || !id || !Number.isFinite(Date.parse(lease)) || ids.includes(id) ||
      createHash('sha256').update(exclusions).digest('hex')!==excludedDigest)
    throw Error('Invalid Vercel refresh scope');
  await tx`SELECT set_config('verdict.rotation_game',${id},true),
    set_config('verdict.rotation_lease',${lease},true), set_config('verdict.exclusions',${exclusions},true)`;
}

// The queue may wait behind other provider requests. Compare the exact
// observation (including PostgreSQL microseconds) in the lease UPDATE so a
// concurrent refresh wins even when this UPDATE waits for its row lock.
export function acquireRotationLease(tx, game, now, lockCutoff) {
  return tx`UPDATE public.games g SET is_refreshing=true, refresh_started_at=${now}
    WHERE g.id=${game.id} AND g.is_adult IS FALSE
      AND g.igdb_id=${game.igdb_id} AND g.rawg_id=${game.rawg_id}
      AND g.steam_app_id IS NOT DISTINCT FROM ${game.steam_app_id}
      AND g.last_enriched_at IS NOT DISTINCT FROM ${game.queued_enriched_at}::timestamptz
      AND (g.is_refreshing IS NOT TRUE OR g.refresh_started_at < ${lockCutoff} OR g.refresh_started_at IS NULL)
      AND NOT EXISTS (SELECT FROM public.maintenance_item_due_state s
        WHERE s.game_id=g.id AND s.job='re-enrich' AND s.failures>0 AND s.next_attempt_at>now())
      ${ownedRotationCandidate(tx,true)}
    RETURNING g.id`;
}

// The Vercel writer cannot insert mappings. Reject missing claims before
// spending provider quota or taking a lease. A game owning all three claims
// still fails ingest if a sibling advertises one of its IDs. Keep the later
// independent rechecks in case the catalogue changes during provider reads.
export function ownedRotationCandidate(sql, enabled) {
  if (!enabled) return sql``;
  return sql`AND EXISTS (SELECT 1 FROM public.game_sources rawg
      WHERE rawg.game_id=g.id AND rawg.source_name='rawg' AND rawg.source_game_id=g.rawg_id::text)
    AND EXISTS (SELECT 1 FROM public.game_sources igdb
      WHERE igdb.game_id=g.id AND igdb.source_name='igdb' AND igdb.source_game_id=g.igdb_id::text)
    AND (g.steam_app_id IS NULL OR (g.steam_app_id>0 AND EXISTS (
      SELECT 1 FROM public.game_sources steam WHERE steam.game_id=g.id
        AND steam.source_name='steam' AND steam.source_game_id=g.steam_app_id::text)))
    AND NOT EXISTS (SELECT 1 FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
    AND NOT EXISTS (SELECT FROM public.games o WHERE o.steam_app_id=g.steam_app_id AND o.id<>g.id)
    AND NOT EXISTS (SELECT FROM public.games o WHERE o.igdb_id=g.igdb_id AND o.id<>g.id)
    AND NOT EXISTS (SELECT FROM public.games o WHERE o.rawg_id=g.rawg_id AND o.id<>g.id)`;
}
