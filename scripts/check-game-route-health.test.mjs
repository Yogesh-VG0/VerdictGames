import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogueHealthAccepted, checkGameRouteHealth, checkPublicCatalogueHealth } from './check-game-route-health.mjs';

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

function publicFixture({ observation = ranked, detail = ranked, pageGeneration = activeGeneration,
  signedCount = '1,200', signedAt = ranked.playersUpdatedAt, signedTotal = '5,000', titleScore = 85 } = {}) {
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
    if (pathname === '/api/games/age-of-empires-iii-definitive-edition') return Response.json({ success: true,
      data: { steamAppId: 933110, verdictScore: 85,
        steamReviewSummary: { appId: 933110, purchase: 'steam', scope: 'all-languages', positive: 4000, total: 5000 } } });
    assert.ok(pathname.startsWith('/game/'));
    return new Response(`<link rel="canonical" href="${value}"><title>A game — ${titleScore}/100 Verdict</title><main>
      <div><span>Last Steam observation</span><span>${signedCount}</span></div>
      <p>Observed <time dateTime="${signedAt}">Observation date</time></p>
      <p>Very Positive<!-- --> on Steam · <!-- -->4,000<!-- --> positive<!-- --> out of <!-- -->${signedTotal}<!-- --> reviews from Steam purchasers across all languages</p>
      </main>`, {
      headers: { 'content-type': 'text/html', 'x-verdict-generation': pageGeneration },
    });
  };
}

test('rejects mixed-generation or unsigned canonical HTML even when it returns 200', async () => {
  const healthy = await checkPublicCatalogueHealth({ now, fetcher: publicFixture() });
  assert.equal(healthy.signed, true);
  assert.equal(healthy.activity.state, 'current');
  assert.equal(healthy.activity.signedHtml, 'current');
  assert.equal(healthy.review.state, 'current');
  assert.equal(healthy.review.verdict, 'current');
  for (const pageGeneration of ['', 'b'.repeat(64)]) {
    const result = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({ pageGeneration }) });
    assert.equal(result.signed, false);
    assert.ok(result.pages.every(page => page.passed));
  }
});

test('detects stale signed observations separately from a healthy API and checks visible review and score fields', async () => {
  const stale = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({
    signedAt: '2026-12-07T01:00:00Z', signedTotal: '4,900', titleScore: 83,
  }) });
  assert.equal(stale.activity.state, 'current');
  assert.equal(stale.activity.signedHtml, 'overdue');
  assert.equal(stale.review.state, 'mismatch');
  assert.equal(stale.review.verdict, 'mismatch');
  for (const [signedCount, expected] of [['1,190', 'count-mismatch'], ['unavailable', 'missing']]) {
    const result = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({ signedCount }) });
    assert.equal(result.activity.signedHtml, expected);
  }
});

test('requires a current browser observation when a signed page omits volatile activity', async () => {
  const fetcher = publicFixture({ signedCount: 'unavailable' });
  let calls = 0;
  const hydrated = await checkPublicCatalogueHealth({ now, fetcher, browserObservation: async (slug, generation, observedAt) => {
    calls++;
    assert.equal(slug, ranked.slug);
    assert.equal(generation, activeGeneration);
    assert.equal(observedAt, ranked.playersUpdatedAt);
    return ranked;
  } });
  assert.equal(calls, 1);
  assert.equal(hydrated.activity.signedHtml, 'missing');
  assert.equal(hydrated.activity.browser, 'current');

  const stale = await checkPublicCatalogueHealth({ now, fetcher: publicFixture({
    signedAt: '2026-12-07T01:00:00Z',
  }), browserObservation: async () => { calls++; return ranked; } });
  assert.equal(calls, 1);
  assert.equal(stale.activity.browser, 'not-run');
  assert.equal(stale.activity.signedHtml, 'overdue');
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

test('keeps the leader and rotates two additional activity probes without hiding their failures', async () => {
  const alternatives = ['fixture-second', 'fixture-third', 'fixture-fourth'].map((slug, index) => ({
    ...ranked, id: slug, slug, steamAppId: index + 2,
  }));
  const selected = [];
  const probe = async (day, badSignedObservation) => {
    const at = now + day * 86_400_000;
    const time = new Date(at - 10 * 60_000).toISOString();
    const items = [ranked, ranked, ...alternatives].map(game => ({ ...game, playersUpdatedAt: time }));
    const baseline = publicFixture({ detail: items[0], signedAt: time });
    return checkPublicCatalogueHealth({ now: at, fetcher: async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/search') return Response.json({ success: true, data: { items } });
      if (pathname.startsWith('/api/games/fixture-')) {
        const candidate = items.find(item => item.slug === pathname.split('/').at(-1));
        selected.push(candidate.slug);
        return Response.json({ success: true, data: candidate });
      }
      return (badSignedObservation && pathname.startsWith('/game/fixture-')
        ? publicFixture({ signedAt: '2026-12-06T00:00:00Z' }) : baseline)(url, options);
    } });
  };
  const first = await probe(0, false);
  assert.equal(catalogueHealthAccepted(first), true);
  assert.equal(first.activitySamples.length, 3);
  assert.equal(first.activitySamples[0].slug, ranked.slug);
  const next = await probe(1, true);
  assert.equal(next.activity.signedHtml, 'current');
  assert.ok(next.activitySamples.slice(1).every(sample => sample.signedHtml === 'overdue'));
  assert.equal(catalogueHealthAccepted(next), false);
  assert.equal(new Set(selected).size, 3);
});
