import {firstDay,lastDay,dayMs} from './observation-week.mjs';
import {inspectRotationJournal} from './enrichment-capacity.mjs';
import {matchesSlot,hourlyPlayersCron} from '../../ops/maintenance-cron/slots.mjs';

export async function readMonitor(sql) {
  const journal=await inspectRotationJournal(sql);
  const [sample]=await sql.begin('read only',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1400ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    return tx`WITH runs AS MATERIALIZED (
      SELECT job_name,status,rows_updated,finished_at,metadata ? 'rejected_keys' AS rejected,
        metadata ? 'nominal_slot' AS scheduled, metadata ? 'parent_slot' AS companion
      FROM public.scheduler_runs WHERE started_at>now()-interval '4 days'
    ), feeds AS (
      SELECT feed_key,fetched_at FROM public.gx_cache WHERE feed_key IN
      ('news_popular','news_feed','deals','free_to_play','discovery:rawg:upcoming:v1','discovery:calendar:week:v1','discovery:upcoming:art:v1')
      UNION ALL SELECT 'discovery',saved_at FROM public.discovery_groups WHERE key='daily'
      UNION ALL SELECT kind,max(saved_at) FROM public.discovery_snapshots GROUP BY kind
    )
    SELECT pg_database_size(current_database())::int AS database,
      (SELECT jsonb_object_agg(schemaname||'.'||relname,pg_total_relation_size(relid)) FROM pg_stat_user_tables
        WHERE schemaname IN ('public','catalogue_mutation')) AS sizes,
      (SELECT jsonb_object_agg(feed_key,round(extract(epoch FROM now()-fetched_at)/3600,2)) FROM feeds) AS feeds,
      (SELECT max(published_at) FROM catalogue_mutation.discovery_release d JOIN public.scheduler_runs r ON r.id=d.run_id
        WHERE d.generation=r.metadata->>'storefront_confirmation') AS admitted,
      bool_or(rejected AND finished_at>=now()-interval '6 hours') AS key,
      max(finished_at) FILTER (WHERE job_name='refresh-player-counts' AND scheduled AND status='success' AND rows_updated>0) AS last_players,
      max(finished_at) FILTER (WHERE job_name='refresh-steam-reviews' AND companion AND status='success' AND rows_updated>0) AS last_reviews
    FROM runs`;
  });
  const age=t=>t?Math.round((Date.now()-Date.parse(t))/36000)/100:null;
  const discovery=['discovery','events','game','discovery:calendar:week:v1','discovery:upcoming:art:v1'].map(k=>sample.feeds[k]);
  return {...sample,players:age(sample.last_players),coverage:age(sample.last_reviews),intake:age(sample.admitted),
    discovery:discovery.every(Number.isFinite)?Math.max(...discovery):null,upcoming:sample.feeds['discovery:rawg:upcoming:v1'],
    games:journal.total,refresh:journal.day,undo:journal.journal_bytes};
}

export async function firstWeek(sql,now=Date.now()) {
  const days=[];
  for(let from=firstDay;from<=lastDay;from+=dayMs){
    const start=new Date(from),end=new Date(from+dayMs);
    const [row]=await sql.begin('read only',async tx=>{
      await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms'").simple();
      return tx`SELECT
        (SELECT jsonb_agg(jsonb_build_object('slot',p.metadata->>'nominal_slot',
             'evidence',p.metadata->'review_evidence','status',r.status,'written',r.rows_updated)
             ORDER BY p.started_at)
          FROM public.scheduler_runs p LEFT JOIN public.scheduler_runs r
            ON r.job_name='refresh-steam-reviews' AND r.started_at BETWEEN p.started_at AND p.started_at+interval '1 hour'
            AND r.metadata->>'parent_slot'=p.metadata->>'nominal_slot'
            AND r.metadata->>'github_run_id'=p.metadata->>'github_run_id'
          WHERE p.job_name='refresh-player-counts' AND p.metadata ? 'github_run_id'
            AND p.started_at>=${start} AND p.started_at<${end}
            AND p.metadata->>'nominal_slot' IS NOT NULL) AS reviews,
        (SELECT count(distinct d.game_id)::int FROM catalogue_mutation.discovery_release d
         JOIN public.scheduler_runs r ON r.id=d.run_id WHERE d.published_at>=${start} AND d.published_at<${end}
         AND r.metadata->>'storefront_confirmation'=d.generation) AS added,
        (SELECT count(distinct j.game_id)::int FROM catalogue_mutation.rotation_undo j JOIN public.games g ON g.id=j.game_id
          WHERE j.reverted_at IS NULL AND j.lease>=${start}::timestamptz-interval '10 minutes' AND j.lease<${end}
          AND j.due_after->>'job'='re-enrich' AND j.due_after->>'failures'='0' AND j.due_after->>'game_id'=j.game_id::text
          AND j.identity_keys=jsonb_build_array(g.slug,g.rawg_id,g.igdb_id,g.steam_app_id)
          AND j.prior ? 'last_enriched_at' AND j.applied->>'last_enriched_at' IS DISTINCT FROM j.prior->>'last_enriched_at'
          AND (j.applied->>'last_enriched_at')::timestamptz>=j.lease
          AND (j.applied->>'last_enriched_at')::timestamptz>=${start} AND (j.applied->>'last_enriched_at')::timestamptz<${end}
          AND NOT EXISTS(SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)) AS refreshed,
        (SELECT jsonb_agg(job_name||' '||(metadata->>'nominal_slot')) FROM public.scheduler_runs
          WHERE started_at>=${start} AND started_at<${end}::timestamptz+interval '1 hour' AND status='success'
          AND metadata ? 'nominal_slot') AS receipts`;
    });
    const missed=[];
    for(const [job,cron] of [['refresh-player-counts',hourlyPlayersCron],['refresh-upcoming-snapshot','53 2,8,14,20 * * *'],
      ['refresh-trending','17 0,12 * * *'],['re-enrich','47 6,13 * * *']]) {
      for(let hour=0;hour<24;hour++){
        const t=from+hour*3600000+Number(cron.split(' ')[0])*60000;
        if(matchesSlot(cron,t)&&!row.receipts?.includes(job+' '+new Date(t).toISOString())) missed.push(job+' '+hour+'h');
      }
    }
    days.push({date:start.toISOString().slice(0,10),added:row.added,// The rotation journal may prune superseded entries after 60 days.
      refreshed:now-from>=60*dayMs?null:row.refreshed,missed,reviews:row.reviews});
  }
  return days;
}