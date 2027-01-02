import {legacySharedSteamKeys} from '../../src/lib/utils/steam-identity.mjs';

export const coveragePartitions = 16;
const limit = 1250;

export async function measureReviewPartition(tx, index) {
  if(!Number.isInteger(index)||index<0||index>=coveragePartitions)throw Error('Invalid Steam coverage partition');
  const lower=index.toString(16)+'0000000-0000-0000-0000-000000000000';
  const upper=index.toString(16)+'fffffff-ffff-ffff-ffff-ffffffffffff';
  const [result]=await tx`
    WITH games_in_range AS MATERIALIZED (
      SELECT id,slug,steam_app_id FROM public.games
      WHERE id BETWEEN ${lower}::uuid AND ${upper}::uuid AND steam_app_id>0
      ORDER BY id LIMIT ${limit+1}
    ), owners AS MATERIALIZED (
      SELECT g.id,g.steam_app_id,
        concat(g.slug,':',g.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
        AND NOT EXISTS (
          SELECT FROM public.games other
          WHERE other.steam_app_id=g.steam_app_id AND other.id<>g.id
            AND concat(other.slug,':',other.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
        )
        AND (SELECT array_agg(claim.game_id) FROM (
          SELECT game_id FROM public.game_sources
          WHERE source_name='steam' AND source_game_id=g.steam_app_id::text LIMIT 2
        ) claim)=ARRAY[g.id] AS owned
      FROM games_in_range g WHERE (SELECT count(*) FROM games_in_range)<=${limit}
    ), cache AS (
      SELECT o.id, coalesce(o.owned,false) AS owned, s.failures, s.attempted_at,
        CASE WHEN o.owned AND r.min_app=o.steam_app_id AND r.max_app=o.steam_app_id
          AND r.complete AND r.newest<=now() THEN r.oldest END AS observed
      FROM owners o
      LEFT JOIN public.steam_review_refresh_state s ON s.game_id=o.id
      LEFT JOIN LATERAL (
        SELECT min(steam_app_id) AS min_app,max(steam_app_id) AS max_app,
          min(fetched_at) AS oldest,max(fetched_at) AS newest,
          bool_and(fetched_at IS NOT NULL AND steam_app_id IS NOT NULL) AS complete
        FROM public.steam_reviews WHERE game_id=o.id AND o.owned
      ) r ON true
    )
    SELECT (SELECT count(*)::int FROM games_in_range) AS total,
      count(*) FILTER(WHERE NOT owned)::int AS unverified,
      count(*) FILTER(WHERE failures>0)::int AS failed,
      count(*) FILTER(WHERE attempted_at IS NULL OR attempted_at>now() OR attempted_at<now()-interval '45 days')::int AS unattended,
      count(observed)::int AS cached,
      count(*) FILTER(WHERE observed>=now()-interval '72 hours')::int AS fresh72,
      count(*) FILTER(WHERE observed>=now()-interval '45 days')::int AS fresh45,
      count(*) FILTER(WHERE observed>=now()-interval '7 days')::int AS week,
      ceil(extract(epoch FROM now()-min(observed))/3600)::int AS oldest_hours,
      floor(extract(epoch FROM now())*1000)::bigint::text AS observed_ms
    FROM cache`;
  if(!result||result.total>limit)throw Error('Steam coverage partition exceeds limit');
  const {observed_ms,...counts}=result;
  return {index,at:Number(observed_ms),counts};
}

// Receipts come from separate transactions. They show a rolling census with a
// measured time span and never stand in for one exact current-day observation.
export function combineReviewPartitions(observations,now,maximumAgeMs) {
  if(!Number.isFinite(now)||!Number.isFinite(maximumAgeMs)||maximumAgeMs<=0)
    throw Error('Invalid Steam coverage horizon');
  const sections=new Map();
  const keys=['total','unverified','failed','unattended','cached','fresh72','fresh45','week'];
  for(const {index,at,counts} of observations){
    if(!Number.isInteger(index)||index<0||index>=coveragePartitions||!Number.isInteger(at)||
      at>now||at<now-maximumAgeMs||!counts||!keys.every(k=>Number.isInteger(counts[k])&&counts[k]>=0))
      continue;
    if(counts.total>limit||counts.unverified>counts.total||counts.cached>counts.total-counts.unverified||
      counts.failed>counts.total||counts.unattended>counts.total||
      counts.fresh72>counts.week||counts.week>counts.fresh45||counts.fresh45>counts.cached)continue;
    if((sections.get(index)?.at??-Infinity)<at)sections.set(index,{at,counts});
  }
  const rows=[...sections.values()];
  const summary={partitions:rows.length,expected:coveragePartitions,
    first:rows.length?new Date(Math.min(...rows.map(x=>x.at))).toISOString():null,
    last:rows.length?new Date(Math.max(...rows.map(x=>x.at))).toISOString():null};
  // Do not present a catalogue-wide total from an incomplete coverage cycle.
  if(rows.length!==coveragePartitions)return {...summary,totals:null};
  const totals=Object.fromEntries(keys.map(k=>[k,rows.reduce((n,x)=>n+x.counts[k],0)]));
  return {...summary,totals:{...totals,backlog:totals.total-totals.fresh45}};
}

// One small query on the same connection pool after a verified review batch.
// Both the cursor and the counts travel with that batch's existing receipt.
export async function collectReviewCoverage(sql) {
  return sql.begin('isolation level repeatable read read only',async tx=>{
    await tx.unsafe("SET LOCAL jit='off'; SET LOCAL lock_timeout='150ms'; SET LOCAL statement_timeout='550ms'; SET LOCAL transaction_timeout='1700ms'").simple();
    const [prior]=await tx`SELECT metadata #>> '{coveragePartition,index}' AS part FROM (
      SELECT metadata,status,started_at FROM public.scheduler_runs
      WHERE job_name='refresh-steam-reviews'
      ORDER BY started_at DESC LIMIT 48
    ) recent WHERE status='success' AND metadata ? 'coveragePartition' ORDER BY started_at DESC LIMIT 1`;
    const index=prior?Number(prior.part):coveragePartitions-1;
    if(prior&&!/^([0-9]|1[0-5])$/.test(prior.part))throw Error('Invalid review coverage cursor');
    return measureReviewPartition(tx,(index+1)%coveragePartitions);
  });
}

// One indexed lookback over recent collector receipts. A seven-day hole, an
// invalid receipt, or even one missing range leaves the result incomplete.
export async function readRecentReviewCoverage(sql,now=Date.now()) {
  return sql.begin('read only',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='150ms'; SET LOCAL statement_timeout='550ms'; SET LOCAL transaction_timeout='1700ms'").simple();
    const rows=await tx`SELECT metadata->'coveragePartition' AS partition FROM (
      SELECT metadata,status,started_at,finished_at FROM public.scheduler_runs
      WHERE job_name='refresh-steam-reviews' AND started_at>=now()-interval '72 hours'
      ORDER BY started_at DESC LIMIT 84
    ) recent WHERE status='success' AND finished_at BETWEEN started_at AND now()
      AND jsonb_typeof(metadata->'coveragePartition')='object'`;
    return combineReviewPartitions(rows.map(r=>r.partition),now,72*3600000);
  });
}
