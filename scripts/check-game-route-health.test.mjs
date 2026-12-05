import assert from 'node:assert/strict';
import test from 'node:test';
import { checkGameRouteHealth } from './check-game-route-health.mjs';

test('rotates three bounded public probes and catches error documents with HTTP 200', async () => {
  const requests = [];
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    requests.push(url);
    return new Response(`<link rel="canonical" href="${url}"><main>${
      requests.length === 2 ? '<h1>Game details are temporarily unavailable</h1>' : '<h1>A game</h1>'}</main>`,
    { headers: { 'content-type': 'text/html' } });
  };
  const results = await checkGameRouteHealth({ now: 0, fetcher });
  assert.deepEqual(results.map(row => row.passed), [true, false, true]);
  await checkGameRouteHealth({ now: 86_400_000, fetcher });
  assert.equal(new Set(requests).size, 6);
});
