import assert from 'node:assert/strict';
import { autoSource } from './trial-policy.mjs';

const day = 86400000;
const firstRun = 52392944221;

// Never treat HTTP errors, failed decryption or invalid metadata as evidence
// of retention expiry. Rebuilding is separate from publishing or rendering.
export function authorizeRebuild(env, successful, checkpoints, attempts, now = Date.now()) {
  assert.ok(autoSource(env));
  assert.equal(env.GITHUB_REPOSITORY, 'Yogesh-VG0/VerdictGames');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_RUN_ID, /^\d+$/);
  assert.equal(env.SOURCE_SCHEDULE, 'enabled');
  assert.equal(env.REBUILD_POLICY, 'one-39mb-per-31-days');
  assert.ok(/^[a-f0-9]{64}$/.test(env.SOURCE_KEY));
  assert.ok(successful.length > 0);
  for (const run of successful) {
    assert.equal(run.head_branch, 'main');
    assert.equal(run.status, 'completed');
    assert.equal(run.conclusion, 'success');
    assert.ok(Number.isSafeInteger(run.id) && run.id >= firstRun);
    assert.ok(Date.parse(run.updated_at) <= now - 7 * day);
  }
  for (const [page, name, age] of [[checkpoints, 'sealed-source-v1', 7], [attempts, 'catalogue-rebuild-reservation-v1', 31]]) {
    assert.ok(Array.isArray(page.artifacts) && page.total_count === page.artifacts.length);
    for (const record of page.artifacts) {
      assert.equal(record.name, name);
      assert.ok(Date.parse(record.created_at) <= now - age * day);
      if (page === checkpoints) assert.equal(record.expired, true);
    }
  }
  return { run: env.GITHUB_RUN_ID, reservedAt: now, limit: 39000000, activation: false };
}

export function verifyReservation(env, record, now = Date.now()) {
  assert.equal(env.GITHUB_RUN_ID, record.run);
  assert.equal(env.REBUILD_POLICY, 'one-39mb-per-31-days');
  assert.equal(env.SOURCE_SCHEDULE, 'enabled');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.ok(autoSource(env));
  assert.ok(Number.isSafeInteger(record.reservedAt) && now >= record.reservedAt && now - record.reservedAt < 900000);
  assert.equal(record.limit, 39000000);
  assert.equal(record.activation, false);
  assert.match(env.REBUILD_RECEIPT || '', /^[1-9][0-9]+$/);
  for (const flag of ['RENDER','PRIVATE_STAGE','REHEARSE','RUN_PRIVATE','BOOTSTRAP'])
    assert.ok(!env[flag] || env[flag] === 'false');
}
