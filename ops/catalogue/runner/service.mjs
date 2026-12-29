import { verifyHydration } from './browser-gate.mjs';
import assert from 'node:assert/strict';
import { closed } from './rehearse.mjs';
import { nextTrial } from './trial-policy.mjs';

const hour = 3600000;

// Trials are accepted only from an authenticated checkpoint of a successful
// main run. Missing evidence cannot turn a trial into a persistent deployment.
export function planService(prior, now, failures, enabled) {
  if (!enabled || prior.trials?.length !== 2) return false;
  nextTrial(prior.trials, now, failures);
  const [a,b] = prior.trials;
  for (const trial of [a,b]) {
    assert.match(trial.run, /^[1-9]\d*$/);
    assert.ok(Number.isSafeInteger(trial.total) && trial.total > 0);
    assert.ok(Number.isSafeInteger(trial.reused) && trial.reused >= 0 && trial.reused <= trial.total);
  }
  assert.notEqual(a.run, b.run);
  assert.notEqual(a.generation, b.generation);
  const previous = prior.service;
  if (previous) {
    assert.match(previous.id, /^[a-f0-9-]{36}$/);
    assert.match(previous.run, /^[1-9]\d*$/);
    assert.equal(previous.generation, prior.client.release.generation);
    assert.equal(previous.expires, prior.client.release.expires);
    assert.equal(previous.current, prior.client.checked.client);
    assert.equal(previous.expires, previous.capturedAt + 6 * hour);
    assert.ok(previous.capturedAt > b.capturedAt && previous.capturedAt <= now);
  }
  return failures < 2 && now - (previous?.capturedAt ?? b.capturedAt) >= 2 * hour;
}

export function committedService(source, receipt, env) {
  const upload = source.uploadCheck;
  assert.equal(receipt.run, env.GITHUB_RUN_ID);
  assert.equal(receipt.commit, env.GITHUB_SHA);
  assert.equal(upload.run, receipt.run);
  assert.equal(upload.commit, receipt.commit);
  assert.equal(upload.generation, receipt.generation);
  assert.equal(receipt.generation, source.client.release.generation);
  assert.equal(receipt.current, source.client.checked.client);
  assert.equal(receipt.capturedAt, source.client.release.capturedAt);
  assert.equal(receipt.expires, source.client.release.expires);
  assert.equal(receipt.public, false);
  assert.equal(receipt.serving, true);
  assert.equal(receipt.restored, null);
  assert.equal(receipt.browser.generation, receipt.generation);
  verifyHydration(receipt.browser.hydration,receipt.generation);
  assert.equal(receipt.documents.length, 2);
  assert.equal(receipt.binding, receipt.generation);
  assert.match(receipt.candidate, /^[a-f0-9-]{36}$/);
  assert.notEqual(receipt.candidate, closed);
  const { run, generation, current, capturedAt, expires, commit, candidate:id } = receipt;
  return { run, generation, current, capturedAt, expires, commit, id, projection:upload.stamp.digest };
}

// Keep the old version only when it is still valid and its source matches
// the independently rechecked projection. Otherwise close the private slot.
export function rollbackTarget(base, prior, digest, now = Date.now()) {
  return prior && base === prior.id && /^[a-f0-9]{64}$/.test(digest ?? '') &&
    prior.projection === digest && prior.expires > now + 60000 ? base : closed;
}

// An interrupted runner may have moved the pointer before saving a receipt.
// Only a version owned by this exact workflow and known terminal is eligible
// for cleanup. Never close a competing live or in-flight deployment.
export async function recoverBase({ active, version, verify, deploy, prior, lookup, now = Date.now }) {
  const id = await active();
  if (id === closed) return id;
  const data = await version(id);
  assert.equal(data.id, id);
  const match = /^isolated-(live|check)-([1-9]\d*)$/.exec(data.annotations?.['workers/tag'] ?? '');
  assert.ok(match);
  const [, mode, run] = match;
  await verify(data);
  if (prior?.id === id) {
    assert.equal(mode, 'live');
    assert.equal(prior.run, run);
    return id;
  }
  const info = await lookup(run);
  assert.equal(String(info.id), run);
  assert.equal(info.status, 'completed');
  assert.equal(info.head_branch, 'main');
  assert.equal(info.path, '.github/workflows/catalogue-source.yml');
  assert.equal(info.head_repository?.full_name, 'Yogesh-VG0/VerdictGames');
  assert.ok(['failure','cancelled','timed_out'].includes(info.conclusion) ||
    (info.conclusion === 'success' && Date.parse(info.updated_at) <= now() - 6 * hour));
  assert.equal(await active(), id);
  await deploy(closed);
  assert.equal(await active(), closed);
  return closed;
}

export async function recoverCandidate({ active, deploy, candidate, base, prior, projection }) {
  if (!candidate || await active() !== candidate) return false;
  const target = rollbackTarget(base, prior, projection);
  assert.equal(await active(), candidate);
  await deploy(target);
  assert.equal(await active(), target);
  return true;
}
