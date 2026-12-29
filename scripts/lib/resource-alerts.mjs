import { createHash } from 'node:crypto';

const repo = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames';
const prefix = 'Verdict usage gaps ';

export const isGap = alert => / (?:missing|stale) receipt$/.test(alert);

export function marker(alerts) {
  return prefix + createHash('sha256').update(JSON.stringify(alerts)).digest('hex');
}

// Repeat unresolved missing telemetry on Mondays. Never suppress a measured
// threshold crossing, invalid forecast, new gap, or alert after a missed day.
export function notify(alerts, previous, now = Date.now()) {
  if (!alerts.length) return false;
  return alerts.some(alert => !isGap(alert)) ||
    previous !== marker(alerts) || new Date(now).getUTCDay() === 1;
}

export async function lastMarker({ token, run, now = Date.now(), send = fetch }) {
  if (!token || !/^\d+$/.test(run)) return null;
  const get = async path => {
    const response = await send(repo + path, {
      redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw Error('Run history unavailable');
    return response.json();
  };
  try {
    const { workflow_runs } = await get('/actions/workflows/resource-limits.yml/runs?event=schedule&branch=main&per_page=3');
    const prior = workflow_runs.find(item => item.id < Number(run));
    if (!Number.isSafeInteger(prior?.id) || !['success', 'failure'].includes(prior.conclusion)) return null;
    const age = now - Date.parse(prior.created_at);
    if (!(age > 0 && age < 36 * 3600000)) return null;
    const { jobs } = await get('/actions/runs/' + prior.id + '/jobs');
    const url = jobs.find(job => job.name === 'forecast')?.check_run_url;
    const id = url?.match(/\/check-runs\/(\d+)$/)?.[1];
    if (!id) return null;
    const annotations = await get('/check-runs/' + id + '/annotations');
    return annotations.find(row => row.message?.startsWith(prefix))?.message ?? null;
  } catch {
    return null;
  }
}
