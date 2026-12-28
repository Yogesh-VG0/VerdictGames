import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { restoreSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';
import { autoSource, nextTrial } from './trial-policy.mjs';

const env = process.env;
try {
  let run = false;
  if (!existsSync('reservation.json') && !existsSync('recovery.enc') && autoSource(env) && env.SOURCE_SCHEDULE === 'enabled' && env.REHEARSAL_SERIES === 'private-v1') {
    const prior = restoreSource(readFileSync('previous.enc'), env.SOURCE_KEY);
    const now = Date.now();
    const path = 'https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/workflows/catalogue-source.yml/runs?branch=main&per_page=15';
    const res = await fetch(path, { headers: { authorization: 'Bearer ' + env.GH_TOKEN },
      redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw Error();
    const { workflow_runs: runs } = await res.json();
    if (!Array.isArray(runs) || !runs.length) throw Error();
    const failures = runs.filter(r => ['failure','timed_out','cancelled'].includes(r.conclusion) &&
      Date.parse(r.created_at) > now - 6 * 3600000).length;
    run = nextTrial(prior.trials ?? [], now, failures);
    console.log('Prior private checks:', prior.trials?.length ?? 0, 'recent failures:', failures);
  }
  appendFileSync(env.GITHUB_OUTPUT, 'run=' + run + '\n');
} catch {
  // A transient history outage cannot prevent a scheduled source refresh.
  console.warn('::warning::Private rehearsal deferred pending evidence');
  appendFileSync(env.GITHUB_OUTPUT, 'run=false\n');
}
