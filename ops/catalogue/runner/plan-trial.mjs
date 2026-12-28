import { planService } from './service.mjs';
import { writeFileSync, existsSync, readFileSync, appendFileSync } from 'node:fs';
import { restoreSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';
import { autoSource, nextTrial } from './trial-policy.mjs';

const env = process.env;
let due = false;
try {
  let run = false;
  if (!existsSync('reservation.json') && !existsSync('recovery.enc') && autoSource(env) && env.SOURCE_SCHEDULE === 'enabled' && env.REHEARSAL_SERIES === 'private-v1') {
    const prior = restoreSource(readFileSync('previous.enc'), env.SOURCE_KEY);
    const now = Date.now();
    due = env.SERVICE_POLICY === 'isolated-v1' && prior.trials?.length === 2 &&
      now - (prior.service?.capturedAt ?? prior.trials[1].capturedAt) >= 2 * 3600000;
    const path = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/catalogue-source.yml/runs?branch=main&per_page=15';
    const res = await fetch(path, { headers: { authorization: 'Bearer ' + env.GH_TOKEN },
      redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw Error();
    const { workflow_runs: runs } = await res.json();
    if (!Array.isArray(runs) || !runs.length) throw Error();
    const failures = runs.filter(r => ['failure','timed_out','cancelled'].includes(r.conclusion) &&
      Date.parse(r.created_at) > now - 6 * 3600000).length;
    run = nextTrial(prior.trials ?? [], now, failures);
    // A failed cooldown job cannot keep the next retry locked forever.
    // Limit service attempts independently in each six-hour UTC interval.
    const interval = 6 * 3600000;
    const serviceFailures = runs.filter(r => ['failure','timed_out','cancelled'].includes(r.conclusion) &&
      Date.parse(r.created_at) >= Math.floor(now / interval) * interval).length;
    if (planService(prior, now, serviceFailures, env.SERVICE_POLICY === 'isolated-v1')) {
      writeFileSync('service-prior.json', JSON.stringify(prior.service ?? null), {flag:'wx', mode:0o600});
      appendFileSync(env.GITHUB_ENV, 'SERVICE_RUN=true\n');
      run = true;
    }
    if (due && !run) throw Error();
    console.log('Prior private checks:', prior.trials?.length ?? 0, 'recent failures:', failures);
  }
  appendFileSync(env.GITHUB_OUTPUT, 'run=' + run + '\n');
} catch {
  // Do not allow a successful source-only job to hide an overdue service.
  if (due) {
    console.error('::error::Private service renewal overdue or cooling down');
    process.exitCode = 1;
  }
  console.warn('::warning::Private rehearsal deferred pending evidence');
  appendFileSync(env.GITHUB_OUTPUT, 'run=false\n');
}
