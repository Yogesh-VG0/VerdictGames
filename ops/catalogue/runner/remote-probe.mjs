import { originSlot } from './retained-origin.mjs';
import { execFileSync } from 'node:child_process';
import { verifyHydration } from './browser-gate.mjs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { qualifyBrowser } from './qualify-browser.mjs';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { slot as privateSlot } from './rehearse.mjs';

const service = process.env.SERVICE_RUN === 'true';
const retained = process.argv[2] === 'retained-read';
const slot = retained ? originSlot : privateSlot;
if (retained) assert.ok(service);
const remote = retained || process.argv[2] === 'read';
assert.ok(remote || process.argv[2] === 'preflight');
const configPath = join(mkdtempSync(join(tmpdir(), 'catalogue-binding-')), 'wrangler.json');
writeFileSync(configPath, JSON.stringify({ name: slot, compatibility_date: '2026-11-10',
  workers_dev: false, preview_urls: false,
  services: [{ binding: 'RECEIPT', service: slot, remote: true,
    ...(remote ? { entrypoint: 'CatalogueReceipt' } : {}) },
    ...(service && remote ? [{ binding: 'SERVICE', service: slot, remote: true, entrypoint: 'CatalogueService' }] : [])] }));
const { getPlatformProxy } = createRequire(new URL('../staging/package.json', import.meta.url))('wrangler');
// Only controlled labels leave the child. Raw Wrangler diagnostics, response
// bodies and provider tokens must never appear in the public Actions log.
const mark = step => process.stdout.write('probe-step '+step+'\n');
let platform;
mark('connect');
try {
  platform = await getPlatformProxy({ configPath, remoteBindings: true, persist: false });
  if (!remote) {
    mark('isolation');
    const res = await platform.env.RECEIPT.fetch('https://private.invalid/', { redirect: 'manual' });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(await res.text(), '');
  } else {
    const rows = [];
    for (const family of ['game','developers']) {
      mark(family);
      const { generation, path, length, expires } = await platform.env.RECEIPT.inspect(family);
      rows.push({ generation, path, length, expires });
    }
    const receipt = JSON.parse(readFileSync('delivery/receipt.json'));
    mark('inventory');
    const browser = await qualifyBrowser(platform.env.RECEIPT, receipt, undefined, mark);
    let binding;
    if (service) {
      const pages = [];
      for (const current of [false, true]) {
        mark(current ? 'binding-current' : 'binding-missing');
        const nonce = crypto.randomUUID();
        const r = await platform.env.SERVICE.fetch('https://www.verdict.games/game/portal-2', {
          method:'HEAD', redirect:'manual', headers: {
            'x-verdict-history':nonce, 'x-verdict-pilot-generation':receipt.generation,
            ...(current && { 'x-verdict-service-generation':receipt.generation }),
          },
        });
        assert.equal(r.status, current ? 204 : 503);
        assert.equal(r.headers.get('cache-control'), 'private, no-store');
        assert.equal(r.headers.get('x-verdict-history'), current ? nonce : null);
        assert.equal(r.headers.get('x-verdict-pilot-generation'), current ? receipt.generation : null);
      }
      for (const row of rows) {
        mark(row.path.startsWith('/game/') ? 'binding-game' : 'binding-developers');
        const url = 'https://www.verdict.games' + row.path;
        const response = await platform.env.SERVICE.fetch(url, {
          redirect:'manual', headers:{ 'x-verdict-service-generation':receipt.generation,
            'x-verdict-service-format':'gzip', 'accept-encoding':'gzip' },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.equal(response.headers.get('x-nextjs-deployment-id'), receipt.deployment);
        for (const key of ['x-vercel-id','location','set-cookie','x-robots-tag']) assert.ok(!response.headers.has(key));
        // The local Wrangler transport may decode a service response.
        const bytes = Buffer.from(await response.arrayBuffer());
        const body = bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes, {maxOutputLength:2000000}) : bytes;
        assert.equal(body.length, row.length);
        assert.ok(body.includes('rel="canonical" href="' + url + '"') && body.includes('</html>'));
        pages.push({path:row.path,html:body.toString('utf8'),headers:{
          'server-timing':response.headers.get('server-timing'),
          'content-security-policy':response.headers.get('content-security-policy'),
          'x-nextjs-deployment-id':receipt.deployment,
        }});
      }
      mark('hydration');
      const directory = 'delivery/client/public/vg-catalogue/_next/static';
      const bytes = execFileSync(process.execPath, ['ops/catalogue/runner/browser-runner.mjs'], {
        env:{PATH:process.env.PATH, HOME:process.env.HOME, CI:'true'},
        input:JSON.stringify({pages,receipt,directory}), timeout:30000, killSignal:'SIGKILL',
        maxBuffer:16384, stdio:'pipe',
      });
      browser.hydration = JSON.parse(bytes);
      verifyHydration(browser.hydration,receipt.generation);
      binding = receipt.generation;
    }
    mark('receipt');
    writeFileSync(retained ? 'retained-rows.json' : 'private-rows.json', JSON.stringify({ rows, browser, binding }), { flag: 'wx' });
  }
} finally {
  await platform?.dispose();
}
