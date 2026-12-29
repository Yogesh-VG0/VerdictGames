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

// A single database observation can attest to both disabled copies only
// when the two immutable uploads were already read back before it began.
export function verifyPair(primary, origin, record, now = Date.now()) {
  verifyFreshness(primary,record,now);
  assert.equal(origin.closedVersion,'654ab290-0bd9-4e09-a088-950b1b247ee2');
  assert.equal(primary.closedVersion,'683e0161-ae45-4c1c-a01d-d1a633ac833b');
  for (const field of ['wrapper','catalogue','current','generation'])
    assert.match(primary[field],/^[a-f0-9]{64}$/);
  for (const field of ['wrapper','catalogue','current','previous','generation','capturedAt','expires','run','commit'])
    assert.equal(primary[field],origin[field]);
  assert.notEqual(origin.id,primary.id);
  assert.equal(record.retainedUpload,origin.id);
  assert.match(origin.id,/^[a-f0-9-]{36}$/);
  assert.ok(Number.isSafeInteger(origin.files) && origin.files>=3 && origin.files<=primary.files);
  return verifyFreshness(origin,{...record,upload:origin.id},now);
}
