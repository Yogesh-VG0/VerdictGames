import { dispatchCredential } from './dispatch-credential.mjs';

const api = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions';
const workflow = api + '/workflows/catalogue-source.yml';
const minute = 60_000;

// A successful empty or skipped job is not a receipt. Only repair missing
// incremental checks. A corrupt/missing seed never authorizes a full export.
export function recoveryDecision(runs, checkpoint, now) {
  if (!Array.isArray(runs) || !Number.isSafeInteger(now)) throw Error('Unverified run history');
  const age = r => now - Date.parse(r.created_at);
  if (runs.some(r => r.head_branch !== 'main' || !Number.isSafeInteger(r.id) || !(age(r) >= 0)))
    throw Error('Invalid run history');
  if (runs.some(r => r.status !== 'completed')) return 'busy';
  const success = runs.find(r => r.conclusion === 'success');
  if (!success || !checkpoint || checkpoint.expired !== false || checkpoint.name !== 'sealed-source-v1' ||
      checkpoint.workflow_run?.id !== success.id || !(checkpoint.size_in_bytes > 0 && checkpoint.size_in_bytes <= 13000000) ||
      age(success) >= 47 * 60 * minute) return 'missing';
  if (age(success) < 195 * minute) return 'current';
  if (runs.some(r => age(r) < 40 * minute)) return 'cooldown';
  if (runs.filter(r => age(r) < 6 * 60 * minute && r.conclusion === 'failure').length >= 2) return 'limited';
  return 'recover';
}

export async function watchCatalogue(env, { send = fetch, now = Date.now, credential = dispatchCredential } = {}) {
  const token = await credential(env, send, now);
  if (!token) throw Error('No dispatcher credential');
  async function github(url, payload) {
    const response = await send(url, {
      method: payload ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'User-Agent': 'VerdictGames-maintenance-cron', 'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json' },
      ...(payload && { body: JSON.stringify(payload) }),
    });
    if (!response.ok) throw Error('Catalogue watchdog HTTP ' + response.status);
    if (payload) return response.body?.cancel();
    return response.json();
  }
  const { workflow_runs: runs } = await github(workflow + '/runs?branch=main&per_page=10');
  const success = runs.find(r => r.conclusion === 'success');
  let checkpoint;
  if (success && Number.isSafeInteger(success.id)) {
    const data = await github(api + '/runs/' + success.id + '/artifacts?per_page=5');
    checkpoint = data.artifacts.find(a => a.name === 'sealed-source-v1');
  }
  const result = recoveryDecision(runs, checkpoint, now());
  if (result === 'recover' && env.CATALOGUE_WATCHDOG === 'enabled') {
    await github(workflow + '/dispatches', { ref: 'main', inputs: { watchdog: true } });
  }
  console.info(JSON.stringify({ sourceWatchdog: result, mode: env.CATALOGUE_WATCHDOG }));
  if (result === 'missing' || result === 'limited') throw Error('Catalogue source requires recovery');
  return result;
}
