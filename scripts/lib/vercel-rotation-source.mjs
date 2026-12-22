import { createHash } from 'node:crypto';
import { observeVercel } from '../observe-vercel.mjs';
import { vercelRotation } from '../../ops/maintenance-cron/vercel-rotation.mjs';
import { assertCatalogueMaintenanceTriggers } from './guarded-catalogue-write.mjs';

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

  const triggers=await sql.begin('read only',async tx=>{
    await tx`SET LOCAL statement_timeout='1200ms'`;
    return tx`SELECT tgname,tgenabled FROM pg_catalog.pg_trigger
      WHERE tgrelid='public.games'::regclass AND NOT tgisinternal`;
  });
  assertCatalogueMaintenanceTriggers(triggers,['refresh_explore_inputs','set_games_updated_at','zzz_refresh_explore_classification']);
  const observation=await observeVercel({chunk:env.VERDICT_VERCEL_HOME_CHUNK,policy:env.CATALOGUE_PAIR_POLICY_ENABLED});
  console.log('Verified enrichment origin '+JSON.stringify(observation));
  return ids;
}
