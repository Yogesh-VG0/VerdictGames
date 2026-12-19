import assert from 'node:assert/strict';
import test from 'node:test';
import { checkGXFeedHealth } from './check-gx-feed-health.mjs';

const now = Date.parse('2026-12-19T13:35:20.685Z');
const hour = 60 * 60_000;

async function checkAge(age, { source = 'provider-refresh', valid = true } = {}) {
  return checkGXFeedHealth({
    clock: () => now,
    fetcher: async url => {
      const kind = url.endsWith('/deals') ? 'deals' : 'news';
      const headers = { [`x-verdict-${kind}-source`]: source };
      if (age !== null) headers[`x-verdict-${kind}-fetched-at`] = new Date(now - age).toISOString();
      const data = [{ id: kind === 'news' ? 123 : 'offer-1', title: 'A game' }];
      return Response.json({ success: valid, data }, { headers });
    },
  });
}

test('fresh provider responses allow small clock differences with the runner', async () => {
  for (const age of [-2_000, -404, 0, hour - 1]) {
    assert.deepEqual((await checkAge(age)).map(result => result.state), Array(3).fill('current'));
  }
});

test('missing, future, stale and invalid evidence still fail the health check', async () => {
  const cases = [
    [-2_001, {}, 'unknown-freshness'],
    [null, {}, 'unknown-freshness'],
    [hour, {}, 'degraded'],
    [0, { source: 'unverified' }, 'degraded'],
    [0, { valid: false }, 'invalid-feed'],
  ];
  for (const [age, options, state] of cases) {
    assert.deepEqual((await checkAge(age, options)).map(result => result.state), Array(3).fill(state));
  }
});
