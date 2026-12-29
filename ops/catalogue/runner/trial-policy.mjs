import assert from 'node:assert/strict';

export function autoSource(env) {
  return env.GITHUB_EVENT_NAME === 'schedule' ||
    (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.WATCHDOG === 'true' &&
      /^\d+$/.test(env.APP_ACTOR || '') && env.GITHUB_ACTOR_ID === env.APP_ACTOR);
}

export function authorizeSlot(env) {
  assert.equal(env.GITHUB_REPOSITORY, 'Yogesh-VG0/VerdictGames');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_RUN_ID, /^\d+$/);
  if (env.SERVICE_RUN === 'true') {
    assert.equal(env.SERVICE_POLICY, 'isolated-v1');
    assert.ok(autoSource(env));
  }
  if (autoSource(env)) {
    assert.equal(env.SOURCE_SCHEDULE, 'enabled');
    assert.equal(env.RUN_PRIVATE, 'true');
    assert.equal(env.REHEARSAL_SERIES, 'private-v1');
  } else {
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.GITHUB_ACTOR_ID, '175027490');
  }
}

// This counter limits private qualification uploads only. Continue normal
// source checks after the series and never infer that a public release exists.
export function nextTrial(prior, now, recentFailures) {
  assert.ok(Array.isArray(prior) && prior.length <= 2);
  let last = 0;
  for (const item of prior) {
    assert.match(item.generation, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(item.capturedAt) && item.capturedAt > last && item.capturedAt <= now);
    last = item.capturedAt;
  }
  return prior.length < 2 && now - last >= 120 * 60000 && recentFailures < 2;
}

// Independent from the visibility credential. A grant can reach only the
// retained service, never the source-only job or an owner rehearsal.
export function originTrialGrant(env, generation) {
  if (!env.ORIGIN_TRIAL && !env.ORIGIN_TRIAL_KEY) return {};
  authorizeSlot(env);
  assert.equal(env.SERVICE_RUN, 'true');
  assert.equal(env.ORIGIN_TRIAL, 'two-pages-v1');
  assert.match(generation, /^[a-f0-9]{64}$/);
  const key = env.ORIGIN_TRIAL_KEY;
  if (!/^[a-f0-9]{64}$/.test(key ?? '') || key === env.LEDGER_READ?.trim() || key === generation)
    throw Error('Invalid trial credential');
  return { CATALOGUE_TRIAL_ACCESS: {type:'secret_text', text:generation+':'+key} };
}
