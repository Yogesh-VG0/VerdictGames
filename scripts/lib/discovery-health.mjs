const ageLimit = 48 * 3600000;

export function discoveryAlerts(times, run, now = Date.now()) {
  const fresh = value => {
    const age = now - Date.parse(value);
    return age >= 0 && age <= ageLimit;
  };
  const alerts = [];
  if (!run || run.conclusion !== 'success' || !fresh(run.created_at))
    alerts.push('latest completed discovery job failed, missing or stale');
  for (const key of ['details','events','covers','week']) {
    if (!fresh(times?.[key])) alerts.push('missing or stale discovery ' + key);
  }
  return alerts;
}

export async function checkDiscovery(sql, token) {
  if (!token) throw Error('Missing run reader');
  const response = await fetch('https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/discovery.yml/runs?branch=main&status=completed&per_page=1', {
    headers: {Authorization:'Bearer '+token}, redirect:'error', signal:AbortSignal.timeout(6000),
  });
  if (!response.ok) throw Error('Discovery run read failed');
  const run = (await response.json()).workflow_runs?.[0];
  const [times] = await sql.begin('read only', async tx => {
    await tx`SET LOCAL statement_timeout='1200ms'`;
    return tx`SELECT
      (SELECT max(saved_at) FROM public.discovery_snapshots WHERE kind='game') AS details,
      (SELECT saved_at FROM public.discovery_snapshots WHERE kind='events' AND source_id=0
        AND jsonb_array_length(payload->'items')>0) AS events,
      (SELECT fetched_at FROM public.gx_cache WHERE feed_key='discovery:upcoming:art:v1'
        AND jsonb_typeof(payload)='object' AND payload<>'{}'::jsonb) AS covers,
      (SELECT fetched_at FROM public.gx_cache WHERE feed_key='discovery:calendar:week:v1'
        AND jsonb_array_length(payload)>0) AS week`;
  });
  return {times, run:run?.id, alerts:discoveryAlerts(times,run)};
}
