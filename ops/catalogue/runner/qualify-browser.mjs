import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogueRevision } from '../../../src/lib/catalogue-revision.mjs';

const contentTypes = { js:'text/javascript; charset=utf-8', css:'text/css; charset=utf-8',
  woff2:'font/woff2', png:'image/png', ico:'image/x-icon' };

export async function qualifyBrowser(remote, receipt, directory = 'delivery/client/public/vg-catalogue/_next/static', mark = () => {}) {
  const { generation, client } = receipt;
  assert.match(generation, /^[a-f0-9]{64}$/);
  const files = readdirSync(directory, { recursive:true, withFileTypes:true });
  assert.ok(files.every(x => x.isFile() || x.isDirectory()));
  const names = readdirSync(directory, { recursive:true })
    .filter(name => name.includes('/') || name.includes('\\')).map(name => name.replaceAll('\\','/')).sort();
  assert.ok(names.length > 0 && names.length <= 1024 && names.length === client.files);
  assert.equal(files.filter(x => x.isFile()).length, names.length);
  // Reject a transition mismatch before downloading the browser inventory.
  const history = { current:204, session:409, prior:409, offline:503 };
  for (const [mode, status] of Object.entries(history)) {
    mark('history-'+mode);
    const result = await remote.history(mode);
    mark('history-result-'+mode);
    // Wrangler can return a service-binding proxy with a distinct prototype.
    // Validate the wire fields strictly without comparing runtime metadata.
    assert.deepEqual(Object.fromEntries(Object.entries(result)), {
      mode, status, generation, revision: status === 503 ? null : catalogueRevision,
    });
  }
  const proof = createHash('sha256');
  let bytes = 0;
  for (let batch = 0; batch * 3 < names.length; batch++) {
    mark('assets-'+batch);
    const result = await remote.browser(batch);
    mark('assets-result-'+batch);
    assert.equal(result.batch, batch);
    assert.equal(result.count, names.length);
    assert.equal(result.generation, generation);
    const expected = names.slice(batch * 3, batch * 3 + 3).map(name => {
      const data = readFileSync(join(directory, name));
      bytes += data.length;
      const type = contentTypes[name.split('.').at(-1)];
      assert.ok(type);
      return [name, createHash('sha256').update(data).digest('hex'), data.length, type];
    });
    assert.deepEqual(result.entries, expected);
    proof.update(JSON.stringify(expected));
  }
  mark('asset-bytes');
  assert.equal(bytes, client.bytes);
  return { generation, files:names.length, bytes, digest:proof.digest('hex'), history };
}
