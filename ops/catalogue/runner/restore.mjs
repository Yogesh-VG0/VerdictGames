import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync, mkdtempSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { authorizeRebuild } from './rebuild.mjs';
import { candidates, chooseSeed } from './checkpoint.mjs';

const env = process.env;
const api = 'repos/Yogesh-VG0/VerdictGames/actions/';
const gh = path => execFileSync('gh', ['api', api + path], { maxBuffer: 13000000, timeout: 30000,
  env: { PATH: env.PATH, HOME: env.HOME, GH_TOKEN: env.GH_TOKEN }, stdio: ['ignore', 'pipe', 'ignore'] });
const download = a => gh('artifacts/' + a.id + '/zip');
const extract = zip => {
  const file = join(mkdtempSync(join(env.RUNNER_TEMP, 'sealed-')), 'seed.zip');
  writeFileSync(file, zip, { flag: 'wx', mode: 0o600 });
  try {
    return execFileSync('unzip', ['-p', file, 'source.enc'],
      { maxBuffer: 12582912, timeout: 15000, stdio: ['ignore','pipe','ignore'] });
  } finally {
    unlinkSync(file);
  }
};

try {
  assert.equal(env.GITHUB_REPOSITORY, 'Yogesh-VG0/VerdictGames');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  for (const path of ['source.enc','previous.enc','recovery.enc','reservation.json']) assert.ok(!existsSync(path));
  const { workflow_runs: runs, total_count: count } = JSON.parse(gh(
    'workflows/catalogue-source.yml/runs?branch=main&status=success&per_page=100'));
  let retention = 7;
  if (env.BOOTSTRAP === 'true') {
    assert.equal(count, 0);
    assert.equal(runs.length, 0);
  } else {
    const page = JSON.parse(gh('artifacts?name=sealed-source-v1&per_page=100'));
    const { artifacts } = page;
    const list = candidates(runs, artifacts, Date.now());
    if (!list.length) {
      const attempts = JSON.parse(gh('artifacts?name=catalogue-rebuild-reservation-v1&per_page=100'));
      const reservation = authorizeRebuild(env, runs, page, attempts);
      writeFileSync('reservation.json', JSON.stringify(reservation), { flag: 'wx' });
      appendFileSync(env.GITHUB_OUTPUT, 'reserve=true\n');
    } else {
      const chosen = chooseSeed(list, env.SOURCE_KEY, download, extract);
      if (env.DRILL === 'true') {
        assert.equal(env.GITHUB_ACTOR_ID, '175027490');
        assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
        // Corrupt an in-memory copy. Never touch the stored artifact or
        // replace the actual run's checkpoint with the drill's older seed.
        const backup = chooseSeed(list, env.SOURCE_KEY, a =>
          a.workflow_run.id === chosen.run ? Buffer.alloc(0) : download(a), extract);
        assert.notEqual(chosen.run, backup.run);
        console.log('Controlled missing checkpoint recovered from run', backup.run);
      }
      retention = chosen.retention;
      writeFileSync(chosen.recovery ? 'recovery.enc' : 'previous.enc', chosen.bytes, { flag: 'wx', mode: 0o600 });
      console.log('Authenticated checkpoint from run', chosen.run, 'source only recovery', chosen.recovery);
    }
  }
  appendFileSync(env.GITHUB_OUTPUT, 'retention=' + retention + '\n');
} catch {
  console.error('Unable to authenticate a compatible checkpoint. Full export refused.');
  process.exitCode = 1;
}
