import assert from 'node:assert/strict';

// Called inside the serialized publisher job. Never replay an earlier attempt,
// even on failure: a lost response could have left an administrative hold.
export async function firstScheduledMeter(env, intent, request = fetch) {
  if (env.GITHUB_RUN_ATTEMPT !== '1') return false;
  const token = env.STEAM_SCHEDULE_READ_TOKEN;
  assert.ok(token && env.GITHUB_EVENT_NAME === 'schedule', 'Missing schedule read authority');
  const day = new Date(intent.start).toISOString().slice(0, 10);
  const url = new URL('https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/reviewed-steam-score-correction.yml/runs');
  url.search = new URLSearchParams({ event: 'schedule', created: day, per_page: '100' });
  const res = await request(url, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  assert.ok(res.ok, 'Scheduled meter history unavailable');
  const { total_count: count, workflow_runs: runs } = await res.json();
  assert.ok(Array.isArray(runs) && runs.length === count && count > 0 && count <= 100 &&
    new Set(runs.map(r => r.id)).size === count &&
    runs.every(r => Number.isSafeInteger(r.id) && r.event === 'schedule' &&
      Number.isSafeInteger(r.run_number) && r.created_at.startsWith(day + 'T')),
  'Incomplete scheduled meter history');
  const current = runs.find(r => String(r.id) === env.GITHUB_RUN_ID);
  assert.ok(current && String(current.run_number) === env.GITHUB_RUN_NUMBER &&
    Date.parse(current.created_at) >= Date.parse(intent.start) &&
    Date.parse(current.created_at) < Date.parse(intent.until), 'Unconfirmed scheduled meter run');
  return runs.every(r => r.id === current.id || r.run_number > current.run_number);
}
