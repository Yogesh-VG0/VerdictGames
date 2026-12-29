import { authorizeSlot } from './trial-policy.mjs';
import { stageRetainedAssets } from '../../../scripts/lib/catalogue-retained.mjs';
import { originBase } from './retained-origin.mjs';
﻿import { verifyUploadedModules } from './verify-upload.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const origin = process.argv[2] === 'stage-retained';
const slot = origin ? 'verdictgames-free-opennext-poc' : 'verdictgames-catalogue-browser-qa';
const closedVersion = origin ? '61242eff-12a8-4e43-a25a-84615a9ee2c1' : '683e0161-ae45-4c1c-a01d-d1a633ac833b';
const env = process.env;
const hash = data => createHash('sha256').update(data).digest('hex');
const read = path => JSON.parse(readFileSync(path));
const root = resolve('delivery-single');
const dir = join(root, 'worker');
const uploadDir = origin ? resolve('retained-worker') : dir;
let phase = 'context';
let status;
try {
  authorizeSlot(env);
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
  let baseVersion = !origin && env.SERVICE_RUN === 'true' ? read('service-base.json').id : closedVersion;
  if (origin && env.RETAINED_ORIGIN==='paired-v1') {
    phase='origin rollback receipt';
    assert.equal(env.RETAINED_PHASE,'before-recheck');
    baseVersion=await originBase((await get('/deployments')).deployments[0].versions,
      id=>get('/versions/'+id,base.replace('/workers/scripts/','/workers/workers/')),
      async path=>{
        const res=await fetch('https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/runs/'+path,{
          redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+env.GH_TOKEN}});
        assert.ok(res.ok);
        return res.json();
      },read('private-upload.json'));
    writeFileSync('origin-base.json',JSON.stringify({id:baseVersion,run:env.GITHUB_RUN_ID}),{flag:'wx'});
  }
  assert.match(baseVersion, /^[a-f0-9-]{36}$/);
  async function verifyClosed() {
    phase = 'deployment';
    const active = (await get('/deployments')).deployments[0].versions;
    assert.equal(active.length, 1);
    assert.equal(active[0].percentage, 100);
    assert.equal(active[0].version_id, baseVersion);
    phase = 'visibility';
    const sub = await get('/subdomain');
    assert.equal(sub.enabled, false);
    assert.equal(sub.previews_enabled, false);
    assert.deepEqual((await get('/schedules')).schedules, []);
  }
  await verifyClosed();
  if (process.argv[2] === 'upload' || origin) {
    phase = 'validate';
    const proof = read(join(root, 'proof.json'));
    const cfg = read(join(dir, 'wrangler.json'));
    const receipt = read('delivery/receipt.json');
    assert.equal(proof.active, false);
    assert.equal(proof.expires, receipt.expires);
    assert.equal(proof.generation, receipt.generation);
    assert.ok(proof.expires > Date.now() + 3 * 3600000);
    assert.ok(proof.files <= 20000 && proof.compressed < 3000000);
    const wrapper=readFileSync(join(dir,'index.mjs'));
    const catalogue=readFileSync(join(dir,'catalogue.mjs'));
    assert.equal(hash(wrapper), proof.wrapper);
    assert.equal(hash(catalogue), proof.catalogue);
    assert.equal(proof.catalogue, receipt.worker.digest);
    assert.equal(cfg.workers_dev, false);
    assert.equal(cfg.preview_urls, false);
    assert.ok(!cfg.routes && !cfg.route && !cfg.name && !cfg.triggers && !cfg.build);
    assert.equal(cfg.assets.run_worker_first, true);
    assert.equal(cfg.assets.directory, '../assets');
    assert.equal(cfg.assets.binding, 'ASSETS');
    assert.ok(Object.values(cfg.vars).every(x => x === 'off'));
    assert.deepEqual(cfg.services, [{ binding: 'LEDGER', service: 'verdictgames-withdrawal-ledger-rehearsal' }]);
    if (origin) {
      phase = 'retained proof';
      assert.equal(env.SERVICE_RUN,'true');
      if (env.RETAINED_ORIGIN==='stage-v1') {
        const service=read('verified-service.json');
        assert.equal(service.run,env.GITHUB_RUN_ID);
        assert.equal(service.commit,env.GITHUB_SHA);
        assert.equal(service.id,read('private-rehearsal.json').candidate);
        const serving=(await get('/deployments',base.replace(slot,'verdictgames-catalogue-browser-qa'))).deployments[0].versions;
        assert.deepEqual(serving.map(v=>[v.version_id,v.percentage]),[[service.id,100]]);
        assert.equal(service.generation,proof.generation);
        assert.equal(service.current,receipt.client.current);
        assert.equal(service.expires,proof.expires);
      } else {
        // Upload both disabled versions before one shared source check.
        // Neither upload authorizes traffic or a service pointer.
        assert.equal(env.RETAINED_ORIGIN,'paired-v1');
        assert.equal(env.RETAINED_PHASE,'before-recheck');
      }
      const privateUpload=read('private-upload.json');
      assert.equal(privateUpload.active,false);
      assert.equal(privateUpload.status,'verified-private-upload');
      for (const field of ['generation','wrapper','catalogue','expires'])
        assert.equal(privateUpload[field],proof[field]);
      assert.equal(privateUpload.run,env.GITHUB_RUN_ID);
      assert.equal(privateUpload.commit,env.GITHUB_SHA);
      const {packs,graphs,inventory}=read('retained-input.json');
      assert.ok(!env.RETAINED_PACKS || env.RETAINED_PACKS==='inventory-v1');
      assert.equal(inventory!==undefined,env.RETAINED_PACKS==='inventory-v1');
      const retained=stageRetainedAssets(join(root,'assets'),resolve('retained-assets'),packs,
        graphs.map(({sha256,manifest})=>({sha256,manifest:Buffer.from(manifest,'base64')})),receipt,inventory);
      if (inventory) assert.equal(retained.files,privateUpload.files);
      // The first Wrangler invocation can leave .wrangler/tmp. Do not
      // reuse that workspace or copy arbitrary entries into this version.
      mkdirSync(uploadDir);
      writeFileSync(join(uploadDir,'index.mjs'),wrapper,{flag:'wx'});
      writeFileSync(join(uploadDir,'catalogue.mjs'),catalogue,{flag:'wx'});
      cfg.assets.directory='../retained-assets';
      writeFileSync(join(uploadDir,'wrangler.json'),JSON.stringify(cfg),{flag:'wx'});
      proof.files=retained.files;
    }
    assert.deepEqual(readdirSync(uploadDir).sort(), ['catalogue.mjs','index.mjs','wrangler.json']);
    const tag = (origin ? 'retained-' : 'catalogue-') + env.GITHUB_RUN_ID;
    phase = 'upload';
    // Upload only. Never call deploy or modify triggers from this job.
    const wrangler = resolve('ops/catalogue/staging/node_modules/wrangler/bin/wrangler.js');
    execFileSync(process.execPath, [wrangler, 'versions', 'upload', '--name', slot, '--no-bundle', '--tag', tag], {
      cwd: uploadDir, stdio: 'ignore', timeout: origin ? 120000 : 480000,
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
    writeFileSync(origin ? 'retained-upload.json' : 'private-upload.json', JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(record));
  } else {
    console.log('Private slot confirmed closed');
  }
} catch {
  console.error('Private catalogue stage stopped', phase, status || 'no response');
  process.exitCode = 1;
}
