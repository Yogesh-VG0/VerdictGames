import assert from 'node:assert/strict';
import { migrationDigest } from './reconcile-current-data.mjs';

export const expiredId = 'dd9478b798807bf38bb89f23ef35b247f9b86c272c4daa7162ebd83cef35b917';
export const replacementId = 'acdb7115347d3fc60074958261917cca3c2ac8025f7d1bc1133b3987c491b477';
export const approvedSlot = '2026-12-16T09:13:00.000Z';
const deadline = Date.parse('2026-12-16T09:42:00Z');

export function eligibleHandoff({ candidate, slot, attempt, from, until, now }) {
  if (attempt !== '1' || !Number.isSafeInteger(from) || !Number.isSafeInteger(until) ||
      !Number.isSafeInteger(now) || now < from || now >= until || candidate === expiredId) return false;
  return candidate !== replacementId ||
    (slot === approvedSlot && from === Date.parse(approvedSlot) && until === deadline);
}

// Both envelopes must already have passed HMAC and candidate identity checks.
// A different predecessor, changed payload or even a recovered claim stops intake.
export function assertReplacement({ prior, next, expiredCandidate, seal, completion, claimed, now }) {
  assert.equal(expiredCandidate, expiredId);
  assert.equal(prior.id, expiredId);
  assert.equal(next.id, replacementId);
  assert.equal(migrationDigest(prior.candidate), expiredId);
  assert.equal(migrationDigest(next.candidate), replacementId);
  assert.equal(claimed, 0);
  assert.ok(now >= prior.candidate.until && now < Date.parse(approvedSlot));
  assert.deepEqual(next.candidate, { ...prior.candidate, from: Date.parse(approvedSlot), until: deadline });
  assert.ok(seal && completion);
  assert.deepEqual(seal, completion);
}
