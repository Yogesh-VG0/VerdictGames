import assert from 'node:assert/strict';

// A fresh source observation qualifies only this exact disabled upload.
// A prior observation never authorizes a second activation attempt.
export function verifyFreshness(proof, record, now = Date.now()) {
  assert.equal(proof.status, 'verified-private-upload');
  assert.equal(proof.active, false);
  assert.equal(proof.run, record.run);
  assert.equal(proof.commit, record.commit);
  assert.equal(proof.generation, record.generation);
  assert.equal(proof.id, record.upload);
  assert.ok(Number.isSafeInteger(record.started) && record.started >= proof.verifiedAt);
  assert.ok(Number.isSafeInteger(record.checked) && record.checked >= record.started);
  assert.ok(record.checked <= now && now - record.started < 120000);
  assert.ok(proof.expires > now + 10800000);
  assert.ok(Number.isSafeInteger(record.queries) && record.queries > 0 && record.queries <= 95);
  assert.ok(Number.isSafeInteger(record.bytes) && record.bytes > 0 && record.bytes <= 1000000);
  return record;
}
