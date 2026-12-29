import { retentionExpired } from './recovery-retention.mjs';
﻿import { dispatchCredential } from './dispatch-credential.mjs';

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
  const success = runs.find(r => r.conclusion === 'success' && r.id === checkpoint?.workflow_run?.id);
  if (!success || !checkpoint || checkpoint.expired !== false || checkpoint.name !== 'sealed-source-v1' ||
      checkpoint.workflow_run?.id !== success.id || !(checkpoint.size_in_bytes > 0 && checkpoint.size_in_bytes <= 13000000) ||
      (age(success) >= 47 * 60 * minute && !(age(success) < 167 * 60 * minute &&
        Date.parse(checkpoint.expires_at) > now + 30 * minute))) return 'missing';
  // A newer source-only job does not extend a live generation's lease.
  // This marker can only accelerate a repair, never delay the source check.
  const serviceDue = checkpoint.serviceStarted !== undefined &&
    (!Number.isSafeInteger(checkpoint.serviceStarted) || checkpoint.serviceStarted > now ||
      now - checkpoint.serviceStarted >= 155 * minute);
  if (!serviceDue && age(success) < 195 * minute) return 'current';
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
    if (!response.ok) {
      const phase = payload ? 'dispatch' : url.includes('artifacts') ? 'checkpoint' : 'history';
      await response.body?.cancel();
      throw Error('Catalogue watchdog ' + phase + ' HTTP ' + response.status);
    }
    if (payload) return response.body?.cancel();
    return response.json();
  }
  // GitHub embeds the repository and owner in every run. Keep the common
  // path small but never infer recovery authority from a truncated failure list.
  const recent = count => github(workflow + '/runs?branch=main&per_page=' + count);
  let { workflow_runs: runs } = await recent(3);
  async function receipt(run) {
    if (!run || !Number.isSafeInteger(run.id)) return;
    const data = await github(api + '/runs/' + run.id + '/artifacts?per_page=5');
    const matches = data.artifacts.filter(a => a.name === 'sealed-source-v1');
    if (matches.length !== 1 || matches[0].workflow_run?.id !== run.id) return;
    const clocks = data.artifacts.filter(a => a.name?.startsWith('service-clock-v1-'));
    if (!clocks.length) return matches[0];
    const stamp = /^service-clock-v1-(\d{13})$/.exec(clocks[0].name);
    const trusted = clocks.length === 1 && clocks[0].workflow_run?.id === run.id &&
      clocks[0].expired === false && clocks[0].size_in_bytes > 0 && stamp;
    return { ...matches[0], serviceStarted: trusted ? Number(stamp[1]) : 0 };
  }
  let latest = runs.find(r => r.conclusion === 'success');
  let checkpoint = await receipt(latest);
  let result = recoveryDecision(runs, checkpoint, now());
  if (runs.length === 3 && (result === 'missing' || result === 'recover')) {
    // The head may change between calls. Repeat the overlap, cooldown and
    // failure checks against the full original window before any dispatch.
    runs = (await recent(10)).workflow_runs;
    const success = runs.find(r => r.conclusion === 'success');
    if (success?.id !== latest?.id) checkpoint = await receipt(success);
    latest = success;
    result = recoveryDecision(runs, checkpoint, now());
  }
  let history = runs;
  if (result === 'missing') {
    // Only on failure, check a bounded list of retained seeds. The runner
    // independently verifies ownership, success, ZIP digest and decryption.
    const page = await github(api + '/artifacts?name=sealed-source-v1&per_page=100');
    const { artifacts } = page;
    const retained = artifacts.filter(a => a.workflow_run?.head_branch === 'main' && !a.expired &&
      a.workflow_run.id !== latest?.id && Number.isSafeInteger(a.workflow_run.id) &&
      Date.parse(a.expires_at) > now() + 30 * minute)
      .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    // A long outage can leave no retained checkpoint and no GitHub schedule.
    // Ask the runner for recovery only after a full day without any attempt.
    // The runner rechecks history and must reserve capacity before reading.
    const prolonged = runs.length > 0 && runs.every(r => r.status === 'completed' &&
      Date.parse(r.updated_at) <= now() - 86400000) && artifacts.every(a => a.expired === true);
    const successes = retained.length || prolonged ?
      (await github(workflow + '/runs?branch=main&status=success&per_page=10')).workflow_runs : [];
    if (prolonged) {
      const reservations = await github(api + '/artifacts?name=catalogue-rebuild-reservation-v1&per_page=100');
      if (retentionExpired(successes, page, reservations, now())) result = 'expired';
    }
    for (const item of retained) {
      const run = successes.find(r => r.id === item.workflow_run.id);
      if (!run) continue;
      history = runs.some(r => r.id === run.id) ? runs : [...runs, run];
      result = recoveryDecision(history, item, now());
      if (result !== 'missing') break;
    }
  }
  if (['recover', 'expired'].includes(result) && env.CATALOGUE_WATCHDOG === 'enabled') {
    await github(workflow + '/dispatches', { ref: 'main', inputs: { watchdog: 'true' } });
  }
  console.info(JSON.stringify({ sourceWatchdog: result, mode: env.CATALOGUE_WATCHDOG }));
  if (result === 'missing' || result === 'limited') throw Error('Catalogue source requires recovery');
  return result;
}
