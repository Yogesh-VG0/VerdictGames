import { createRequire } from 'node:module';
import { join } from 'node:path';
import { qualifyBrowser } from './qualify-browser.mjs';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { slot } from './rehearse.mjs';

const remote = process.argv[2] === 'read';
assert.ok(remote || process.argv[2] === 'preflight');
const configPath = join(mkdtempSync(join(tmpdir(), 'catalogue-binding-')), 'wrangler.json');
writeFileSync(configPath, JSON.stringify({ name: slot, compatibility_date: '2026-11-10',
  workers_dev: false, preview_urls: false,
  services: [{ binding: 'RECEIPT', service: slot, remote: true,
    ...(remote ? { entrypoint: 'CatalogueReceipt' } : {}) }] }));
const { getPlatformProxy } = createRequire(new URL('../staging/package.json', import.meta.url))('wrangler');
let platform;
try {
  platform = await getPlatformProxy({ configPath, remoteBindings: true, persist: false });
  if (!remote) {
    const res = await platform.env.RECEIPT.fetch('https://private.invalid/', { redirect: 'manual' });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(await res.text(), '');
  } else {
    const rows = [];
    for (const family of ['game','developers']) {
      const { generation, path, length, expires } = await platform.env.RECEIPT.inspect(family);
      rows.push({ generation, path, length, expires });
    }
    const receipt = JSON.parse(readFileSync('delivery/receipt.json'));
    const browser = await qualifyBrowser(platform.env.RECEIPT, receipt);
    writeFileSync('private-rows.json', JSON.stringify({ rows, browser }), { flag: 'wx' });
  }
} finally {
  await platform?.dispose();
}
