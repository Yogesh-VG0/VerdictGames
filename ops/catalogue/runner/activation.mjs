import { probeFailure, readCandidate } from './probe-failure.mjs';
import { verifyHydration } from './browser-gate.mjs';
import { verifyFreshness } from './freshness.mjs';
import { autoSource, authorizeSlot, originTrialGrant } from './trial-policy.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { recoverBase, recoverCandidate, rollbackTarget } from './service.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { closed, rehearse, restoreInterrupted, slot } from './rehearse.mjs';
import { verifyUploadedModules } from './verify-upload.mjs';

const env = process.env;
let phase = 'context';
let status, readFailure;
try {
  authorizeSlot(env);
  const { accountId } = JSON.parse(env.PROJECT_CONFIG);
  assert.match(accountId, /^[a-f0-9]{32}$/);
  const token = env.WORKER_TOKEN.trim();
  assert.ok(token);
  const account = 'https://api.cloudflare.com/client/v4/accounts/' + accountId;
  const script = account + '/workers/scripts/' + slot;
  const versions = account + '/workers/workers/' + slot + '/versions/';
  async function api(url, method = 'GET', body) {
    const res = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token,
        'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json' },
      body: body && JSON.stringify(body) });
    status = res.status;
    assert.ok(res.ok);
    const data = await res.json();
    assert.equal(data.success, true);
    return data.result;
  }
  const version = id => api(versions + id);
  async function active() {
    const list = (await api(script + '/deployments')).deployments[0].versions;
    assert.equal(list.length, 1);
    assert.equal(list[0].percentage, 100);
    return list[0].version_id;
  }
  async function deploy(id) {
    await api(script + '/deployments', 'POST', { strategy: 'percentage',
      versions: [{ version_id: id, percentage: 100 }],
      annotations: { 'workers/message': 'Private rehearsal ' + env.GITHUB_RUN_ID } });
  }
  function verify(v) {
    assert.equal(v.env.LEDGER.service, 'verdictgames-withdrawal-ledger-rehearsal');
    assert.equal(v.env.ASSETS.type, 'assets');
    for (const key of ['VERDICT_VISIBILITY_ACCESS','CLIENT_SHA256','ACTIVE_GENERATION','PUBLIC_GENERATION','FLIGHT_GENERATION'])
      assert.equal(v.env[key].type, 'secret_text');
  }
  function probe(mode) {
    status = undefined;
    try {
      execFileSync(process.execPath, ['ops/catalogue/runner/remote-probe.mjs', mode], {
        timeout: env.SERVICE_RUN === 'true' && mode === 'read' ? 100000 : 65000, killSignal: 'SIGKILL', stdio: 'pipe', env: {
          SERVICE_RUN: env.SERVICE_RUN ?? 'false', PATH: env.PATH, HOME: env.RUNNER_TEMP, CI: 'true', WRANGLER_SEND_METRICS: 'false',
          CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token,
        },
      });
    } catch (e) {
      readFailure = probeFailure(e);
      throw e;
    }
  }
  const retain = env.SERVICE_RUN === 'true';
  const read = path => JSON.parse(readFileSync(path));
  const prior = retain ? read('service-prior.json') : null;
  const base = retain && process.argv[2] !== 'preflight' ? read('service-base.json').id : closed;
  phase = 'isolation';
  const domain = await api(script + '/subdomain');
  assert.equal(domain.enabled, false);
  assert.equal(domain.previews_enabled, false);
  assert.deepEqual((await api(script + '/schedules')).schedules, []);
  if (['recover','preflight'].includes(process.argv[2])) {
    phase = 'recovery';
    // A rebuild without a checkpoint starts over with private trials. An
    // old retained pointer can still exist, even though the trial has no prior.
    const automated = autoSource(env) && env.SERVICE_POLICY === 'isolated-v1';
    if (automated && process.argv[2] === 'preflight') {
      const id = await recoverBase({ active, deploy, version, verify, prior, async lookup(run) {
        const res = await fetch('https://api.github.com/repos/Yogesh-VG0/VerdictGames/actions/runs/' + run,
          { headers:{authorization:'Bearer ' + env.GH_TOKEN}, redirect:'error', signal:AbortSignal.timeout(8000) });
        assert.ok(res.ok);
        return res.json();
      } });
      if (retain) writeFileSync('service-base.json', JSON.stringify({id}), {flag:'wx'});
      else assert.equal(id, closed);
    } else if (retain) {
      if (existsSync('service-candidate.json')) {
        const { candidate, projection } = read('service-candidate.json');
        await recoverCandidate({ active, deploy, candidate, base, prior, projection });
      }
    } else if (await restoreInterrupted({ active, deploy, version, verify })) console.log('Restored closed slot');
    if (process.argv[2] === 'preflight') {
      phase = 'remote preflight';
      probe('preflight');
      console.log('Verified private HTTP isolation');
    }
  } else {
    assert.equal(process.argv[2], 'activate');
    phase = 'pin';
    const proof = JSON.parse(readFileSync('private-upload.json'));
    assert.equal(proof.run, env.GITHUB_RUN_ID);
    assert.equal(proof.commit, env.GITHUB_SHA);
    assert.equal(proof.closedVersion, closed);
    const receipt = JSON.parse(readFileSync('delivery/receipt.json'));
    const freshness = verifyFreshness(proof, JSON.parse(readFileSync("freshness.json")));
    const tag = (retain ? 'isolated-live-' : 'isolated-check-') + proof.run;
    const latest = await version('latest');
    assert.equal(latest.id, proof.id);
    assert.equal(latest.annotations['workers/tag'], 'catalogue-' + proof.run);
    assert.equal(await active(), base);
    const key = env.LEDGER_READ?.trim();
    assert.ok(/^[0-9a-f]{64}$/.test(key));
    const secret = text => ({ type: 'secret_text', text });
    const grant = originTrialGrant(env, proof.generation);
    phase = 'prepare';
    const prepared = await api(versions + 'latest', 'PATCH', {
      annotations: { 'workers/tag': tag, 'workers/message': 'Private activation check' },
      env: { ...(retain && { CATALOGUE_TRIAL_ACCESS: grant.CATALOGUE_TRIAL_ACCESS ?? secret('off') }),
        VERDICT_VISIBILITY_ACCESS: secret(key), CLIENT_SHA256: secret(proof.current),
        ACTIVE_GENERATION: secret(proof.generation), PUBLIC_GENERATION: secret(proof.generation),
        FLIGHT_GENERATION: secret(proof.generation) },
    });
    phase = 'verify prepared version';
    assert.match(prepared.id, /^[a-f0-9-]{36}$/);
    const candidate = prepared.id;
    const exact = await version(candidate + '?include=modules');
    assert.equal(exact.annotations['workers/tag'], tag);
    verify(exact);
    if (retain)
      assert.equal(exact.env.CATALOGUE_TRIAL_ACCESS?.type, 'secret_text');
    verifyUploadedModules(exact, candidate, proof, receipt);
    if (retain) writeFileSync('service-candidate.json',
      JSON.stringify({ candidate, projection:freshness.projection }), {flag:'wx'});
    let rows, browser, binding;
    phase = 'activation';
    const result = await rehearse({ active, candidate, proof, base, retain,
      rollback: () => rollbackTarget(base, prior, freshness.projection),
      deploy(id) {
        // Never expire permission to restore the closed version.
        if (id === candidate) verifyFreshness(proof, freshness);
        return deploy(id);
      }, inspect: async family => {
      phase = 'document readback '+family;
      if (!rows) {
        await wait(12000);
        await readCandidate({
          read: () => probe('read'),
          wait,
          confirm: async () => {
            assert.equal(await active(),candidate);
            verifyFreshness(proof,freshness);
            readFailure=undefined;
          },
        });
        readFailure=undefined;
        phase = 'receipt validation';
        ({ rows, browser, binding } = JSON.parse(readFileSync('private-rows.json')));
        if (retain) {
          assert.equal(binding, proof.generation);
          verifyHydration(browser.hydration,proof.generation);
        }
        assert.equal(browser.generation, proof.generation);
        assert.equal(browser.files, receipt.client.files);
        assert.equal(browser.bytes, receipt.client.bytes);
        assert.match(browser.digest, /^[a-f0-9]{64}$/);
        assert.deepEqual(browser.history, { current:204, session:409, prior:409, offline:503 });
        assert.equal(rows.length, 2);
      }
      phase = 'document validation '+family;
      return rows.shift();
    } });
    phase = 'persist';
    writeFileSync('private-rehearsal.json', JSON.stringify({ ...result, freshness, browser, binding, base }), { flag: 'wx' });
    console.log(JSON.stringify({ status: retain ? 'private-serving' : 'private-restored', documents: result.documents, browser, generation: result.generation }));
  }
} catch {
  // A successful rollback can overwrite the last API status. It cannot
  // explain the initiating error or attest to a successful read.
  console.error('Private rehearsal stopped', phase, readFailure ?? 'validation',
    status >= 400 ? 'provider HTTP '+status : '');
  process.exitCode = 1;
}
