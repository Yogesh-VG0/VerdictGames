import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// Read back the exact immutable version, independently of Wrangler's upload
// response and local logs. Never record module contents or binding values.
export function verifyUploadedModules(version, id, proof, receipt, now = Date.now()) {
  assert.equal(version.id, id);
  assert.equal(version.main_module, 'index.mjs');
  assert.ok(version.assets);
  assert.equal(version.modules.length, 2);
  assert.equal(proof.active, false);
  assert.equal(receipt.active, false);
  assert.equal(proof.generation, receipt.generation);
  assert.equal(proof.expires, receipt.expires);
  assert.ok(now >= receipt.capturedAt && now + 3 * 3600000 < proof.expires);
  assert.equal(receipt.expires - receipt.capturedAt, 21600000);
  const expected = new Map([['catalogue.mjs', proof.catalogue], ['index.mjs', proof.wrapper]]);
  for (const mod of version.modules) {
    assert.ok(expected.has(mod.name));
    const bytes = Buffer.from(mod.content_base64, 'base64');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.get(mod.name));
    if (mod.name === 'catalogue.mjs') {
      assert.match(receipt.client.current, /^[a-f0-9]{64}$/);
      assert.match(proof.generation, /^[a-f0-9]{64}$/);
      assert.ok(bytes.includes(receipt.client.current) && bytes.includes(proof.generation));
    }
    expected.delete(mod.name);
  }
  return { status: 'verified-private-upload', id, generation: proof.generation,
    catalogue: proof.catalogue, wrapper: proof.wrapper, current: receipt.client.current,
    previous: receipt.client.previous, files: proof.files, capturedAt: receipt.capturedAt,
    expires: proof.expires, verifiedAt: now, active: false };
}
