import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';

// Use the same daily health snapshot during a publication hold. A suspended
// writer must not turn a stale catalogue into a passing freshness report.
export async function measureEnrichment(tx) {
  const [row] = await tx`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE last_enriched_at BETWEEN now()-interval '7 days' AND now())::int AS week,
      count(*) FILTER (WHERE last_enriched_at BETWEEN now()-interval '45 days' AND now())::int AS fresh,
      count(*) FILTER (WHERE last_enriched_at IS NULL OR last_enriched_at>now())::int AS unknown,
      count(*) FILTER (WHERE last_enriched_at < now()-interval '90 days')::int AS ancient,
      floor(extract(epoch FROM (now()-min(last_enriched_at) FILTER (WHERE last_enriched_at<=now())))/3600)::int AS oldest_hours,
      count(*) FILTER (WHERE igdb_id>0)::int AS gallery_scope,
      count(*) FILTER (WHERE steam_app_id>0)::int AS listing_scope,
      count(*) FILTER (WHERE gallery BETWEEN now()-interval '45 days' AND now())::int AS gallery_fresh,
      count(*) FILTER (WHERE listing BETWEEN now()-interval '45 days' AND now())::int AS listing_fresh,
      floor(extract(epoch FROM (now()-min(gallery) FILTER (WHERE gallery<=now())))/3600)::int AS gallery_oldest_hours,
      floor(extract(epoch FROM (now()-min(listing) FILTER (WHERE listing<=now())))/3600)::int AS listing_oldest_hours,
      count(*) FILTER (WHERE compact BETWEEN now()-interval '7 days' AND now())::int AS compact_week,
      count(*) FILTER (WHERE compact BETWEEN now()-interval '45 days' AND now())::int AS compact_fresh,
      count(*) FILTER (WHERE compact BETWEEN now()-interval '45 days' AND now()
        OR last_enriched_at BETWEEN now()-interval '45 days' AND now())::int AS core_fresh
    FROM (
      SELECT g.last_enriched_at, g.igdb_id, g.steam_app_id,
        CASE WHEN g.igdb_id>0 AND (to_jsonb(s)->>'gallery_igdb_id')::bigint=g.igdb_id
          THEN (to_jsonb(s)->>'gallery_at')::timestamptz END AS gallery,
        CASE WHEN g.steam_app_id>0 AND (to_jsonb(s)->>'listing_app_id')::bigint=g.steam_app_id
          THEN (to_jsonb(s)->>'listing_at')::timestamptz END AS listing,
        (to_jsonb(s)->>'compact_at')::timestamptz AS compact
      FROM public.games g LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
    ) observed`;
  return enrichmentReport(row);
}

export function enrichmentReport(row) {
  const { total, week, fresh, unknown, ancient, oldest_hours } = row;
  if (![total,week,fresh,unknown,ancient].every(n => Number.isSafeInteger(n) && n>=0)
    || !total || week>fresh || fresh+unknown+ancient>total
    || (total===unknown ? oldest_hours!==null : !Number.isSafeInteger(oldest_hours) || oldest_hours<0))
    throw Error('Invalid catalogue enrichment coverage');
  return { ...row, backlog:total-fresh, required_per_day:Math.ceil(total/45),
    distinct_week_floor:Math.ceil(total*7/45),
    below_pace:week*45<total*7 && fresh<total };
}

// One urgent record, then one rotating record, preserving each queue's order.
// Interrupted runs must reach the oldest eligible game before all priority slots.
export function interleaveRefresh(priority, rotating) {
  const result=[];
  for (let i=0; i<Math.max(priority.length, rotating.length); i++) {
    if (i<priority.length) result.push({...priority[i],dueDays:1});
    if (i<rotating.length) result.push({...rotating[i],dueDays:45});
  }
  return result;
}

export function admitsFullRefresh(attempts, capacity=hasOptionalMaintenanceFetchCapacity) {
  // Reserve headroom for search, detail, screenshots and stores including
  // retries before locking a game or recording a failure against its identity.
  return Number.isSafeInteger(attempts) && attempts>0 && capacity('https://api.rawg.io',4*attempts);
}
