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
      floor(extract(epoch FROM (now()-min(last_enriched_at) FILTER (WHERE last_enriched_at<=now())))/3600)::int AS oldest_hours
    FROM public.games`;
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
