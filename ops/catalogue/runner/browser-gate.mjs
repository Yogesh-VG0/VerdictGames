import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { clientEntries } from '../../../scripts/lib/catalogue-static.mjs';

// The upload also holds the previous deployment for open tabs. A new page
// must work from its own graph, including chunks requested after hydration.
export function currentBrowserGraph(receipt, manifest, load) {
  assert.match(receipt.deployment, /^vgcat-[0-9a-f]{32}$/);
  const entries = new Map(clientEntries(manifest, receipt.client.current));
  for (const [name, digest] of entries) {
    assert.equal(createHash('sha256').update(load(name)).digest('hex'), digest);
  }
  return (name, search) => entries.has(name) &&
    (search === '' || search === '?dpl=' + receipt.deployment);
}

// Checked before retaining the new pointer and again before persistence.
export function verifyHydration(proof, generation) {
  assert.equal(proof.generation, generation);
  assert.equal(proof.results.length, 2);
  for (const [i, row] of proof.results.entries()) {
    assert.equal(row.path, i ? '/developers/wooden-crow' : '/game/portal-2');
    assert.equal(row.width, i ? 390 : 1366);
    assert.equal(row.control, i ? 'search' : 'login');
    assert.ok(Number.isSafeInteger(row.files) && row.files >= 2 && row.files <= 1024);
  }
}
