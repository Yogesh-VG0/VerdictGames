import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { qualifyBrowser } from './qualify-browser.mjs';
import { withBrowserAssets } from '../../../scripts/lib/catalogue-client-edge.mjs';
import { readBrowserBatch, readHistoryCheck } from '../../../scripts/lib/catalogue-private-readback.mjs';
import { catalogueRevision } from '../../../src/lib/catalogue-revision.mjs';

test('hosted readback requires every current and rollback asset plus all transition checks', async t => {
  const root = mkdtempSync(join(tmpdir(), 'catalogue-qa-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  mkdirSync(join(root, 'chunks'));
  const generation = '1'.repeat(64);
  const files = {};
  let bytes = 0;
  for (const name of ['chunks/a.js','chunks/b.css','chunks/c.js','chunks/old.js']) {
    const data = Buffer.from(name);
    bytes += data.length;
    writeFileSync(join(root, name), data);
    files[name] = [createHash('sha256').update(data).digest('hex'), data.length];
  }
  const expected = { generation, client:'fixture', expires:200 };
  const receipt = { generation, client:{ files:4, bytes } };
  let failure;
  const env = { LEDGER:{}, VERDICT_VISIBILITY_ACCESS:'fixture', ACTIVE_GENERATION:generation,
    FLIGHT_GENERATION:generation, PUBLIC_GENERATION:generation, CLIENT_SHA256:expected.client,
    ASSETS:{ fetch(url) {
      const name = 'chunks/' + url.split('/').at(-1);
      if (name.endsWith('old.js') && failure === 'missing') return new Response(null, {status:404});
      return new Response(failure === 'corrupt' ? name.toUpperCase() : name);
    } } };
  const worker = withBrowserAssets({ fetch() { assert.fail('No origin calls'); } }, files);
  const remote = {
    async browser(batch) {
      const result = await readBrowserBatch(worker, env, {}, expected, files, batch, () => 1);
      if (failure === 'partial') result.entries.pop();
      if (failure === 'swapped') result.generation = '0'.repeat(64);
      if (failure === 'type') result.entries[0][3] = 'text/plain';
      return result;
    },
    async history(mode) {
      const record = {mode, generation, revision: mode === 'offline' ? null : catalogueRevision,
        status: mode === failure ? 200 : mode === 'current' ? 204 : mode === 'offline' ? 503 : 409 };
      if (failure === 'extra') record.extra = true;
      if (failure === 'mode') record.mode = 'prior';
      if (failure === 'generation') record.generation = '2'.repeat(64);
      if (failure === 'revision') record.revision = null;
      if (failure === 'offline-revision' && mode === 'offline') record.revision = catalogueRevision;
      if (failure === 'status-type') record.status = String(record.status);
      return new Proxy(Object.assign(Object.create(null), record), {});
    },
  };
  const steps=[];
  assert.equal((await qualifyBrowser(remote, receipt, root, step=>steps.push(step))).bytes, bytes);
  assert.ok(steps.indexOf('history-result-offline') < steps.indexOf('assets-0'));
  assert.equal(steps.at(-1),'asset-bytes');
  failure='session';
  const failed=[];
  await assert.rejects(qualifyBrowser(remote,receipt,root,step=>failed.push(step)));
  assert.equal(failed.at(-1),'history-result-session');
  assert.ok(!failed.includes('assets-0'));
  for (failure of ['extra','mode','generation','revision','offline-revision','status-type','missing','corrupt','partial','swapped','type','session','offline','prior','current'])
    await assert.rejects(qualifyBrowser(remote, receipt, root), undefined, failure);
  for (const batch of [-1,1.5,2,'other']) await assert.rejects(remote.browser(batch));
  await assert.rejects(readHistoryCheck(worker, env, {}, expected, '/other', () => 1), /Unknown transition/);
  await assert.rejects(readBrowserBatch(worker, env, {}, expected, files, 0, () => 200), /Unavailable/);
});

import {probeFailure} from './probe-failure.mjs';
test('a rollback cannot replace or expose the private readback failure',()=>{
  const stdout='probe-step game\nprobe-step history-result-session\nprobe-step confidential\n';
  assert.equal(probeFailure({stdout,stderr:'ERR_ASSERTION private value'}),'history-result-session mismatch');
  assert.equal(probeFailure({stdout:'probe-step assets-30\n',code:'ETIMEDOUT'}),'assets-30 timeout');
  assert.equal(probeFailure({stdout:'secret',stderr:'code: 12345'}),'startup failed');
  assert.equal(probeFailure({stdout:'probe-step developers\n',stderr:'does not implement'}),'developers binding-unavailable');
});

test('only a missing receipt method reconnects once under the same live candidate',async()=>{
  const {readCandidate}=await import('./probe-failure.mjs');
  for(const scenario of ['ok','missing','repeated','drift','timeout','assertion','denied','late']){
    const events=[];
    let attempts=0;
    const result=readCandidate({
      wait(ms){events.push(ms)},
      confirm(){events.push('verify'); if(scenario==='drift')throw Error('changed')},
      read(){
        events.push('read');
        if(scenario==='ok'||(++attempts===2 && scenario!=='repeated'))return 'complete';
        throw Object.assign(Error('synthetic'),{
          stdout:'probe-step '+(scenario==='late'?'assets-3':'history-current'),
          stderr:scenario==='denied'?'unsafe':(scenario==='assertion'?'ERR_ASSERTION ':'')+'does not implement',
          code:scenario==='timeout'?'ETIMEDOUT':1,
        });
      },
    });
    if(['ok','missing'].includes(scenario))assert.equal(await result,'complete');
    else await assert.rejects(result);
    assert.deepEqual(events,['missing','repeated'].includes(scenario)?['read',12000,'verify','read']:
      scenario==='drift'?['read',12000,'verify']:['read']);
  }
});
