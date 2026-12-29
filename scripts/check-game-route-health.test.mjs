import assert from 'node:assert/strict';
import test from 'node:test';
import { activityRecoveryWarning, catalogueHealthAccepted, checkGameRouteHealth, checkPublicCatalogueHealth } from './check-game-route-health.mjs';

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
  reviewId = '7ccd3c11-2d98-482d-a313-09827119f2fc', summary = {}, signedCount = '1,200', signedAt = ranked.playersUpdatedAt, signedTotal = '5,000', titleScore = 85 } = {}) {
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
      data: { id: reviewId, slug: 'age-of-empires-iii-definitive-edition', steamAppId: 933110, verdictScore: 85,
        steamReviewSummary: { appId: 933110, purchase: 'steam', scope: 'all-languages', positive: 4000, negative: 1000, total: 5000,
          label: 'Very Positive', observedAt: now - 1000, ...summary } } });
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

test('activation checks exact generation, off-chart identities, and advancing browser samples', async () => {
  const targets = {
    'counter-strike-2': [730, 'b1488368-10a4-424c-b04b-02b045e9071e'],
    'marvel-rivals': [2767030, '05035f3c-cc92-4579-8f47-359340dcb86e'],
    'stardew-valley': [413150, 'a47c3af5-61d1-4416-af66-376c528f61e3'],
  };
  const fallback = publicFixture({ signedCount: 'unavailable' });
  const probe = (expectedGeneration, mismatch = false) => checkPublicCatalogueHealth({
    now, expectedGeneration,
    fetcher: (url, opts) => {
      const [, slug] = new URL(url).pathname.split('/api/games/');
      if (!Object.hasOwn(targets, slug)) return fallback(url, opts);
      const [steamAppId, id] = targets[slug];
      return Response.json({ success: true, data: { ...ranked, slug, steamAppId, id: mismatch ? 'wrong' : id } });
    },
    browserObservation: async () => ({ currentPlayers: ranked.currentPlayers, playersUpdatedAt: ranked.playersUpdatedAt }),
  });
  const ok = await probe(activeGeneration);
  assert.equal(ok.activitySamples.length, 4);
  assert.equal(catalogueHealthAccepted(ok), true);
  assert.equal(catalogueHealthAccepted(await probe('f'.repeat(64))), false);
  assert.equal(catalogueHealthAccepted(await probe(activeGeneration, true)), false);
  const advanced = { ...ranked, playersUpdatedAt: new Date(now - 1000).toISOString(), currentPlayers: 1234 };
  for (const confirm of [false, true]) {
    let reads = 0;
    const result = await checkPublicCatalogueHealth({ now, browserObservation: async () => advanced,
      fetcher: (url, opts) => url.endsWith('/api/games/valheim') && ++reads === 2 && confirm
        ? Response.json({ success: true, data: advanced }) : fallback(url, opts) });
    assert.equal(catalogueHealthAccepted(result), confirm);
    assert.equal(reads, 2);
  }
});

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

test('rate-limited game probe fails the health run without browser or feed fanout', async () => {
  let calls = 0;
  const result = await checkPublicCatalogueHealth({ now, fetcher: async () => {
    calls++;
    return new Response(null, { status: 429 });
  } });
  assert.equal(calls, 1);
  assert.equal(result.failure, 'rate-limited');
  assert.equal(catalogueHealthAccepted(result), false);
});

test('player browser only fetches a bounded number of same-origin observation resources', async () => {
  const { observationBudget } = await import('./check-game-route-health.mjs');
  const allow = observationBudget('example');
  const request = (kind, path = '/_next/static/chunks/demo.js', method = 'GET', host = 'www.verdict.games') => ({
    resourceType: () => kind, method: () => method, url: () => 'https://' + host + path,
  });
  for (const kind of ['image', 'media', 'font']) assert.equal(allow(request(kind)), false);
  assert.equal(allow(request('script', undefined, 'GET', 'other.invalid')), false);
  assert.equal(allow(request('fetch', '/api/games/example','POST')), false);
  for (const path of ['/api/auth/me','/api/games/example/news','/api/games/other','/game/example?_rsc=hash']) {
    assert.equal(allow(request('fetch',path)),false);
  }
  assert.equal(allow(request('document','/game/example')),true);
  assert.equal(allow(request('fetch','/api/games/example?rawgId=123')),true);
  assert.equal(allow(request('stylesheet','/_next/static/style.css')),true);
  const panel = '/api/games/example/reviews?sort=helpful&public=1';
  for (const path of ['/api/games/example/reviews', panel.split('&')[0], panel + '&public=0',
    panel.replace('example', 'other'), panel.replace('helpful', 'newest')]) {
    assert.equal(allow(request('fetch', path)), false);
  }
  assert.equal(allow(request('fetch', panel, 'POST')), false);
  assert.equal(allow(request('fetch', panel, 'HEAD')), false);
  assert.equal(allow(request('fetch', panel)), true);
  for (let i = 0; i < 60; i++) assert.equal(allow(request('script')), true);
  assert.equal(allow(request('script')),false);
});

test('pinned Vercel checks require provider, sitemap, player and review evidence with no legacy fallback', async () => {
  const vercelChunk = 'abcdefgh.js';
  const home = '<script src="/_next/static/immutable/chunks/abcdefgh.js"></script>' +
    Array.from({length: 30}, (_, i) => '<a href="/game/g' + i + '">Game</a>').join('') + '</html>';
  const validMap = '<urlset><url><loc>https://www.verdict.games/game/palworld</loc></url></urlset>';
  const probe = ({ xml = validMap, mixed = false, browserObservation, ...fixture } = {}) => checkPublicCatalogueHealth({
    now, vercelChunk, browserObservation, fetcher: async (url, options) => {
      const path = new URL(url).pathname;
      const headers = { 'x-vercel-id': 'test', 'content-type': 'text/html' };
      if (path === '/') return new Response(home, { headers: { ...headers, age: '10', 'x-vercel-cache': 'HIT' } });
      if (path === '/game/palworld') return new Response('<title>Palworld</title></html>', { headers });
      if (path === '/api/auth/me') return Response.json({ success: false }, {
        status: 401, headers: { ...headers, 'cache-control': 'private, no-store' } });
      if (path === '/sitemap.xml') {
        assert.equal(options.method, 'GET');
        return new Response(xml, { headers: { ...headers, 'content-type': 'application/xml' } });
      }
      const response = await publicFixture(fixture)(url, options);
      response.headers.set('x-vercel-id', 'test');
      if (!mixed) response.headers.delete('x-verdict-generation');
      return response;
    },
  });
  const result = await probe();
  assert.equal(result.signed, false);
  assert.equal(result.vercel.chunk, vercelChunk);
  assert.equal(result.activity.vercelHtml, 'current');
  assert.equal(result.activity.signedHtml, undefined);
  assert.equal(catalogueHealthAccepted({ ...result, signed: true }), false);
  assert.equal(catalogueHealthAccepted(result), true);
  assert.equal(activityRecoveryWarning(result), null);
  // The hourly page may lag one regeneration. Only a current hydrated reading
  // clears it. A missing, older or unavailable browser reading stays an alert.
  const older = { signedAt: '2026-12-08T10:40:00Z' };
  const lagging = await probe({ ...older, browserObservation: async () => ranked });
  assert.deepEqual([lagging.activity.vercelHtml, lagging.activity.browser], ['overdue', 'current']);
  assert.equal(catalogueHealthAccepted(lagging), true);
  assert.match(activityRecoveryWarning(lagging), /1 overdue and 0 missing/);
  assert.equal(activityRecoveryWarning({...lagging, vercel:undefined}), null);
  const deferred = {...lagging, activitySamples:[{...lagging.activity, vercelHtml:'deferred'}]};
  assert.equal(activityRecoveryWarning(deferred), null);
  assert.equal(catalogueHealthAccepted(deferred), true);
  assert.equal(catalogueHealthAccepted({...deferred, activitySamples:[
    {...deferred.activitySamples[0], browser:'missing'},
  ]}), false);
  const mixed = {...lagging, activitySamples:[
    lagging.activity, {...lagging.activity, vercelHtml:'missing', slug:'untrusted'},
    {...lagging.activity, browser:'unavailable'}, {...lagging.activity, state:'identity-mismatch'},
  ]};
  assert.match(activityRecoveryWarning(mixed), /1 overdue and 1 missing/);
  assert.doesNotMatch(activityRecoveryWarning(mixed), /untrusted/);
  assert.equal(catalogueHealthAccepted(mixed), false);
  for (const browserObservation of [undefined, async () => null, async () => { throw Error('closed'); },
    async () => ({ ...ranked, playersUpdatedAt: older.signedAt }), async () => ({ ...ranked, currentPlayers: 1 })]) {
    const unresolved = await probe({ ...older, browserObservation });
    assert.equal(catalogueHealthAccepted(unresolved), false);
    assert.equal(activityRecoveryWarning(unresolved), null);
  }
  for (const invalid of [{ mixed: true }, { xml: '<urlset></urlset>' }, { signedTotal: '3,000' }, { signedCount: '990' }]) {
    assert.equal(catalogueHealthAccepted(await probe(invalid)), false);
  }
  for (const conflict of [{ pairPolicy: 'true' }, { expectedGeneration: activeGeneration }]) {
    await assert.rejects(checkPublicCatalogueHealth({ vercelChunk, ...conflict, fetcher: assert.fail }), /Invalid origin pin/);
  }
});

test('health credentials stay on canonical read requests and cannot follow redirects', async () => {
  const { healthHeaders, healthFetch } = await import('./health-fetch.mjs');
  const key = 'a'.repeat(64);
  const url = 'https://www.verdict.games/api/auth/me';
  assert.equal(healthHeaders(url,'HEAD',{},key)['x-verdict-health'],key);
  for (const target of ['http://www.verdict.games/',url.replace('.games','.games.test'),url.replace('www','u@www')])
    assert.throws(() => healthHeaders(target,'GET',{},key));
  assert.throws(() => healthHeaders(url,'POST',{},key));
  assert.throws(() => healthHeaders(url,'GET',{},'invalid'));
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = async (_,init) => init.redirect;
    assert.equal(await healthFetch(url,{redirect:'follow'}),'manual');
  } finally { globalThis.fetch = previous; }
});

test('review evidence belongs to the exact listing, purchaser scope and retained observation', async () => {
  for (const bad of [{ reviewId: 'other' }, ...[
    { appId: 730 }, { scope: 'english' }, { purchase: 'all' }, { label: '' },
    { observedAt: now + 60_000 }, { observedAt: now - 86_400_001 }, { observedAt: undefined },
    { positive: 0, negative: 0, total: 0 }, { negative: 999 },
  ].map(summary => ({ summary }))]) {
    const result = await checkPublicCatalogueHealth({ now, fetcher: publicFixture(bad) });
    assert.equal(result.review.state, 'invalid-reference');
    assert.equal(catalogueHealthAccepted(result), false);
  }
});

test('a newer zero is valid on detail, but cannot be the ranked popular baseline', async () => {
  const zero = { ...ranked, currentPlayers: 0, playersUpdatedAt: new Date(now - 1000).toISOString() };
  for (const observation of [ranked, zero]) {
    const fetcher = publicFixture({ observation, detail: zero, signedCount: '0', signedAt: zero.playersUpdatedAt });
    const result = await checkPublicCatalogueHealth({ now, fetcher });
    assert.equal(catalogueHealthAccepted(result), observation === ranked);
  }
});

test('a newer server count must agree with one new identity-bound observation', async () => {
  const newer = { ...ranked, playersUpdatedAt: new Date(now - 1000).toISOString(), currentPlayers: 11 };
  for (const response of [newer, { ...newer, id: 'other' }, { ...newer, currentPlayers: 12 }, ranked]) {
    const fixture = publicFixture({ signedAt: newer.playersUpdatedAt, signedCount: '11' });
    let reads = 0;
    const result = await checkPublicCatalogueHealth({ now, fetcher: (url, opts) =>
      url.endsWith('/api/games/valheim') && ++reads === 2
        ? Response.json({ success: true, data: response }) : fixture(url, opts) });
    assert.equal(catalogueHealthAccepted(result), response === newer);
    assert.equal(reads, 2);
  }
});

test('script payloads cannot substitute for rendered counts and reviews', async () => {
  const fixture = publicFixture();
  const result = await checkPublicCatalogueHealth({ now, fetcher: async (url, opts) => {
    const response = await fixture(url, opts);
    return new URL(url).pathname.startsWith('/game/')
      ? new Response((await response.text()).replace('<main>', '<main><script>').replace('</main>', '</script></main>'),
        { headers: response.headers }) : response;
  } });
  assert.equal(result.review.state, 'missing');
  assert.equal(result.activity.signedHtml, 'missing');
  assert.equal(catalogueHealthAccepted(result), false);
});

test('missing browser fields cannot be supplied by spreading the reference over them', async () => {
  const fetcher = publicFixture({ signedCount: 'unavailable' });
  for (const actual of [{}, { currentPlayers: 1200 }, { playersUpdatedAt: ranked.playersUpdatedAt }]) {
    const result = await checkPublicCatalogueHealth({ now, fetcher, browserObservation: async () => actual });
    assert.equal(result.activity.browser, 'missing');
    assert.equal(catalogueHealthAccepted(result), false);
  }
});

test('a different purchaser label is a mismatch even when the totals agree', async () => {
  const fetcher = publicFixture({ summary: { label: 'Mixed' } });
  const result = await checkPublicCatalogueHealth({ now, fetcher });
  assert.equal(result.review.state, 'mismatch');
  assert.equal(catalogueHealthAccepted(result), false);
});
