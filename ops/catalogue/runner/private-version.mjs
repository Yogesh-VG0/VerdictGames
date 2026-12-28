import { verifyUploadedModules } from './verify-upload.mjs';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const slot = 'verdictgames-catalogue-browser-qa';
const closedVersion = '683e0161-ae45-4c1c-a01d-d1a633ac833b';
const env = process.env;
const hash = data => createHash('sha256').update(data).digest('hex');
const read = path => JSON.parse(readFileSync(path));
const root = resolve('delivery-single');
const dir = join(root, 'worker');
let phase = 'context';
let status;
try {
  assert.equal(env.GITHUB_REPOSITORY, 'Yogesh-VG0/VerdictGames');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_ACTOR_ID, '175027490');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_RUN_ID, /^\d+$/);
  const { accountId } = JSON.parse(env.PROJECT_CONFIG);
  const token = env.WORKER_TOKEN.trim();
  assert.match(accountId, /^[a-f0-9]{32}$/);
  assert.ok(token);
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + slot;
  async function get(path, prefix = base) {
    const res = await fetch(prefix + path, { headers: { authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(8000) });
    status = res.status;
    assert.ok(res.ok);
    const data = await res.json();
    assert.equal(data.success, true);
    return data.result;
  }
  async function verifyClosed() {
    phase = 'deployment';
    const active = (await get('/deployments')).deployments[0].versions;
    assert.equal(active.length, 1);
    assert.equal(active[0].percentage, 100);
    assert.equal(active[0].version_id, closedVersion);
    phase = 'visibility';
    const sub = await get('/subdomain');
    assert.equal(sub.enabled, false);
    assert.equal(sub.previews_enabled, false);
    assert.deepEqual((await get('/schedules')).schedules, []);
  }
  await verifyClosed();
  if (process.argv[2] === 'upload') {
    phase = 'validate';
    const proof = read(join(root, 'proof.json'));
    const cfg = read(join(dir, 'wrangler.json'));
    const receipt = read('delivery/receipt.json');
    assert.equal(proof.active, false);
    assert.equal(proof.expires, receipt.expires);
    assert.equal(proof.generation, receipt.generation);
    assert.ok(proof.expires > Date.now() + 3 * 3600000);
    assert.ok(proof.files <= 20000 && proof.compressed < 3000000);
    assert.equal(hash(readFileSync(join(dir,'index.mjs'))), proof.wrapper);
    assert.equal(hash(readFileSync(join(dir,'catalogue.mjs'))), proof.catalogue);
    assert.equal(proof.catalogue, receipt.worker.digest);
    assert.deepEqual(readdirSync(dir).sort(), ['catalogue.mjs','index.mjs','wrangler.json']);
    assert.equal(cfg.workers_dev, false);
    assert.equal(cfg.preview_urls, false);
    assert.ok(!cfg.routes && !cfg.route && !cfg.name && !cfg.triggers && !cfg.build);
    assert.equal(cfg.assets.run_worker_first, true);
    assert.equal(cfg.assets.directory, '../assets');
    assert.equal(cfg.assets.binding, 'ASSETS');
    assert.ok(Object.values(cfg.vars).every(x => x === 'off'));
    assert.deepEqual(cfg.services, [{ binding: 'LEDGER', service: 'verdictgames-withdrawal-ledger-rehearsal' }]);
    const tag = 'catalogue-' + env.GITHUB_RUN_ID;
    phase = 'upload';
    // Upload only. Never call deploy or modify triggers from this job.
    const wrangler = resolve('ops/catalogue/staging/node_modules/wrangler/bin/wrangler.js');
    execFileSync(process.execPath, [wrangler, 'versions', 'upload', '--name', slot, '--no-bundle', '--tag', tag], {
      cwd: dir, stdio: 'ignore', timeout: 480000,
      env: { PATH: env.PATH, HOME: env.RUNNER_TEMP, CI: 'true', WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token },
    });
    phase = 'version';
    const versions = (await get('/versions')).items.filter(x => x.annotations?.['workers/tag'] === tag);
    assert.equal(versions.length, 1);
    const id = versions[0].id;
    assert.match(id, /^[a-f0-9-]{36}$/);
    const version = await get('/versions/' + id);
    const bindings = version.resources.bindings;
    assert.ok(bindings.some(x => x.name === 'ASSETS' && x.type === 'assets'));
    assert.ok(bindings.some(x => x.name === 'LEDGER' && x.service === cfg.services[0].service));
    for (const name of Object.keys(cfg.vars)) assert.ok(bindings.some(x => x.name === name && x.text === 'off'));
    phase = 'module-readback';
    const remote = await get('/versions/' + id + '?include=modules', base.replace('/workers/scripts/', '/workers/workers/'));
    const verified = verifyUploadedModules(remote, id, proof, receipt);
    await verifyClosed();
    const record = { ...verified, run: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, closedVersion };
    writeFileSync('private-upload.json', JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(record));
  } else {
    console.log('Private slot confirmed closed');
  }
} catch {
  console.error('Private catalogue stage stopped', phase, status || 'no response');
  process.exitCode = 1;
}
