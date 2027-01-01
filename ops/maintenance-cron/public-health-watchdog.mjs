import { dispatchCredential } from './dispatch-credential.mjs';

const id = 460313783;
const workflow = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/' + id;
const minute = 60_000;

// Bridge delayed schedule events only. Never interpret a dispatch or a
// completed job as proof of availability. The workflow owns that assertion.
export function healthDecision(runs, now) {
  if (!Array.isArray(runs) || !runs.length || runs.length > 3 || !Number.isSafeInteger(now))
    throw Error('Public health history unavailable');
  for (const run of runs) {
    if (run.workflow_id !== id || run.path !== '.github/workflows/public-page-health.yml' ||
        run.head_branch !== 'main' || !Number.isSafeInteger(run.id) ||
        !(Date.parse(run.created_at) <= now)) throw Error('Invalid public health history');
  }
  if (runs.some(run => run.status !== 'completed')) return 'busy';
  const latest = runs.reduce((a,b) => Date.parse(a.created_at) > Date.parse(b.created_at) ? a : b);
  const age = now - Date.parse(latest.created_at);
  const constrained = now >= Date.parse('2027-01-01T00:00:00Z') && now < Date.parse('2027-01-22T00:00:00Z');
  if (age < (constrained ? 120 : 45) * minute) return 'recent';
  if (latest.conclusion !== 'success' && age < 180 * minute) return 'cooldown';
  return 'overdue';
}

export async function watchPublicHealth(env, { send, now, deadline }) {
  if (!env.GITHUB_DISPATCH_APP_CLIENT_ID) throw Error('Public health requires the repository App');
  const token = await dispatchCredential(env, send, now);
  const headers = {
    Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
    'User-Agent':'VerdictGames-maintenance-cron', 'X-GitHub-Api-Version':'2026-03-10',
  };
  const response = await send(workflow + '/runs?branch=main&per_page=3', {
    method:'GET', headers, redirect:'manual', signal:AbortSignal.timeout(8000),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw Error('Public health history HTTP ' + response.status);
  }
  const { workflow_runs: runs } = await response.json();
  const decision = healthDecision(runs, now());
  const mode = env.PUBLIC_HEALTH_WATCHDOG;
  console.info(JSON.stringify({ publicHealthWatchdog:decision, mode }));
  if (decision !== 'overdue' || mode !== 'enabled') return decision;
  if (!(now() <= deadline)) throw Error('Public health trigger expired');
  // An ambiguous dispatch is never retried on this tick.
  const result = await send(workflow + '/dispatches', {
    method:'POST', headers:{...headers, 'Content-Type':'application/json'},
    redirect:'manual', signal:AbortSignal.timeout(8000), body:JSON.stringify({ref:'main'}),
  });
  await result.body?.cancel();
  if (![200,204].includes(result.status)) throw Error('Public health dispatch HTTP ' + result.status);
  console.info(JSON.stringify({ publicHealthWatchdog:'dispatch-accepted', status:result.status }));
  return 'dispatched';
}
