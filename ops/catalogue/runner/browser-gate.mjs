import assert from 'node:assert/strict';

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
