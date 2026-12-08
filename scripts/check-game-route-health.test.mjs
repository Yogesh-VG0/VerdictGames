import assert from 'node:assert/strict';
import test from 'node:test';
import { checkGameRouteHealth, checkPublicCatalogueHealth } from './check-game-route-health.mjs';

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

const now = Date.parse('2026-12-08T12:00:00Z');
const activeGeneration = 'a'.repeat(64);
const ranked = {
  id: 'sample', slug: 'valheim', steamAppId: 892970, currentPlayers: 1200,
  playersUpdatedAt: '2026-12-08T11:50:00Z',
};

function publicFixture({ observation = ranked, detail = ranked, pageGeneration = activeGeneration } = {}) {
  return async (value, options) => {
    const { pathname } = new URL(value);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (pathname === '/sitemap-catalogue.xml') {
      assert.equal(options.method, 'HEAD');
      return new Response(null, { headers: { 'content-type': 'application/xml', 'x-verdict-generation': activeGeneration } });
    }
    if (pathname === '/api/search') return Response.json({ success: true, data: { items: [observation] } });
    if (pathname === '/api/games/valheim') return Response.json({ success: true, data: detail });
    assert.ok(pathname.startsWith('/game/'));
    return new Response(`<link rel="canonical" href="${value}"><main></main>`, {
      headers: { 'content-type': 'text/html', 'x-verdict-generation': pageGeneration },
    });
  };
}

test('rejects mixed-generation or unsigned canonical HTML even when it returns 200', async () => {
  const healthy = await checkPublicCatalogueHealth({ now, fetcher: publicFixture() });
  assert.equal(healthy.signed, true);
  assert.equal(healthy.activity.state, 'current');
  for (const pageGeneration of ['', 'b'.repeat(64)]) {
    const result = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({ pageGeneration }) });
    assert.equal(result.signed, false);
    assert.ok(result.pages.every(page => page.passed));
  }
});

test('distinguishes normal propagation from overdue data, wrong identity and conflicting counts', async () => {
  const older = { ...ranked, playersUpdatedAt: '2026-12-08T11:40:00Z' };
  const samples = [
    [ranked, older, 'overdue'],
    [{ ...ranked, playersUpdatedAt: '2026-12-08T11:57:00Z' }, older, 'propagating'],
    [ranked, { ...ranked, steamAppId: 1 }, 'identity-mismatch'],
    [ranked, { ...ranked, currentPlayers: 100 }, 'count-mismatch'],
    [{ ...ranked, playersUpdatedAt: '2026-12-06T00:00:00Z' }, ranked, 'invalid-observation'],
    [ranked, { ...ranked, playersUpdatedAt: '2026-12-08T11:59:00Z', currentPlayers: 0 }, 'current'],
  ];
  for (const [observation, detail, expected] of samples) {
    const result = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({ observation, detail }) });
    assert.equal(result.activity.state, expected);
  }
});
