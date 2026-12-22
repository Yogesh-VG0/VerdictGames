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
      return new Response(pathname === '/' ? ['one','two','three'].map(slug => '<a href="/game/'+slug+'">Game</a>').join('') : null, { headers: {
        'content-type': 'text/html',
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

test('limits 429 outages to one attributable request and never reports success', async () => {
  const calls = [];
  const result = await inspectPublicPages({
    clock: () => now,
    send: async (url, options) => {
      calls.push([url, options.headers['User-Agent']]);
      return new Response(null, { status: 429 });
    },
  });
  assert.deepEqual(calls, [['https://www.verdict.games/', 'VerdictGames-PublicHealth/1.0']]);
  assert.match(result.failures.join(), /429/);
  assert.match(result.summary, /not checked/);
});

test('a closed homepage still checks the signed catalogue and all page routes', async () => {
  const calls = [];
  const result = await inspectPublicPages({
    clock: () => now,
    send: async url => {
      calls.push(new URL(url).pathname);
      return new Response(null, { status: 503 });
    },
  });
  assert.deepEqual(calls, ['/', '/search', '/explore', '/calendar', '/sitemap.xml', '/game/valheim']);
  assert.ok(result.failures.includes('/game/valheim'));
});

test('empty and repeated links cannot generate public acceptance evidence',async()=>{
  for (const html of ['<main>Loading</main>', '<a href="/game/a">A</a>'.repeat(5),
    '<script><a href="/game/a"><a href="/game/b"><a href="/game/c"></script>']) {
    const result=await inspectPublicPages({clock:()=>now,send:async()=>new Response(html,{headers:{
      'content-type':'text/html','x-verdict-pages-until':valid,'x-verdict-catalogue-until':valid,
      'x-verdict-application-build':generation,'x-verdict-generation':generation}})});
    assert.deepEqual(result.failures,['homepage lacks populated game links']);
    assert.equal(result.receipt,null);
  }
  const good=await sample({'/':{'x-verdict-application-build':generation}});
  assert.equal(good.receipt.games,3);
});

test('a different home generation cannot substantiate the signed release',async()=>{
  const result=await sample({'/':{'x-verdict-generation':'b'.repeat(64)}});
  assert.ok(result.failures.includes('homepage and sitemap disagree on generation'));
});
