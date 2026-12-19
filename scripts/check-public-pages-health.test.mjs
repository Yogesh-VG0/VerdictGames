import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPublicPages } from './check-public-pages-health.mjs';

const now = Date.parse('2026-12-20T01:00:00Z');
const valid = String(now + 3 * 3_600_000);
const generation = 'a'.repeat(64);

function sample(overrides = {}, expectedBuild) {
  return inspectPublicPages({
    clock: () => now,
    expectedBuild,
    send: async (input, options) => {
      const { pathname } = new URL(input);
      assert.equal(options.redirect, 'manual');
      return new Response(null, { headers: {
        'x-verdict-pages-until': valid,
        'x-verdict-catalogue-until': valid,
        'x-verdict-generation': generation,
        ...overrides[pathname],
      } });
    },
  });
}

test('checks page and signed catalogue deadlines independently', async () => {
  assert.deepEqual((await sample()).failures, []);
  const early = String(now + 2 * 3_600_000);
  const result = await sample({
    '/sitemap.xml': { 'x-verdict-catalogue-until': early },
    '/game/valheim': { 'x-verdict-catalogue-until': early },
  });
  assert.deepEqual(result.failures, ['signed catalogue coverage under 150 minutes or unavailable']);
});

test('reports unsigned or mixed catalogue routes even if they return 200', async () => {
  const mismatch = await sample({ '/game/valheim': { 'x-verdict-generation': 'b'.repeat(64) } });
  assert.deepEqual(mismatch.failures, ['signed game and sitemap disagree on generation or certificate expiry']);
  const missing = await sample({ '/sitemap.xml': { 'x-verdict-catalogue-until': '' } });
  assert.equal(missing.failures.length, 2);
});

test('rejects HTTP 200 from the older application when a release expects a new build', async () => {
  const build = 'c'.repeat(64);
  assert.deepEqual((await sample({ '/': { 'x-verdict-application-build': build } }, build)).failures, []);
  for (const current of [undefined, 'd'.repeat(64)]) {
    const overrides = current ? { '/': { 'x-verdict-application-build': current } } : {};
    const result = await sample(overrides, build);
    assert.deepEqual(result.failures, ['homepage does not identify the expected application build']);
  }
});
