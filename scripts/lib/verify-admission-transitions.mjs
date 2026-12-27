import assert from 'node:assert/strict';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';

// Local next start only. The harness supplies a controlled visibility responder
// and private archive paths. No credentials, cookies, hosted URLs or slug logs.
export async function verifyAdmissionTransitions({ port, settled, active, setState }) {
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
  assert.match(active, /^\/game\/[a-z0-9-]+$/);
  assert.equal(withdrawnCatalogueFallback(active), null);
  assert.equal(settled.length, 13);
  assert.equal(new Set(settled).size, 13);
  assert.equal(settled.filter(path => path.startsWith('/game/')).length, 7);
  for (const path of settled) {
    assert.match(path, /^\/(game|developers)\/[a-z0-9-]+$/);
    assert.equal(withdrawnCatalogueFallback(path)?.status, 404);
  }
  const origin = 'http://127.0.0.1:' + port;
  const views = {
    html: {}, flight: { rsc: '1' }, head: {},
    prefetch: { rsc: '1', 'next-router-prefetch': '1', purpose: 'prefetch' },
  };
  const results = [];
  async function probe(path, view, expected, phase) {
    const headers = views[view];
    const options = {
      method: view === 'head' ? 'HEAD' : 'GET', headers, credentials: 'omit',
      redirect: 'manual', signal: AbortSignal.timeout(4000),
    };
    let response = await fetch(origin + path + (view === 'prefetch' ? '?_rsc=fixture' : ''), options);
    let redirected = false;
    // Next corrects the Flight cache key on a valid route. Never follow a
    // redirect on a refusal or send the probe beyond the exact local path.
    if (response.status === 307 && expected === 200 && headers.rsc) {
      const next = new URL(response.headers.get('location'), response.url);
      assert(next.origin === origin && next.pathname === path && next.searchParams.has('_rsc'));
      await response.body?.cancel();
      response = await fetch(next, options);
      redirected = true;
    }
    assert.equal(response.status, expected, phase + ' ' + view);
    assert(!response.headers.has('set-cookie'));
    const size = (await response.arrayBuffer()).byteLength;
    if (expected === 200) {
      if (view !== 'head') assert(size > 0);
      assert.match(response.headers.get('content-type') ?? '', headers.rsc ? /^text\/x-component/ : /^text\/html/);
    } else {
      for (const key of ['cache-control','cdn-cache-control','vercel-cdn-cache-control']) {
        assert.match(response.headers.get(key) ?? '', /(?:^|,)\s*no-store\s*(?:,|$)/i);
      }
      if (expected === 404) assert.equal(size, 0);
      if (expected === 503) assert.equal(response.headers.get('retry-after'), '30');
    }
    results.push({ phase, view, status: expected, redirected });
  }
  const all = async (path, code, phase) => {
    for (const view of Object.keys(views)) await probe(path, view, code, phase);
  };
  try {
    await setState('good');
    await all(active, 200, 'before');
    for (const path of settled) {
      const [, route, slug] = path.split('/');
      const api = '/api/' + (route === 'game' ? 'games' : route) + '/' + slug;
      const encoded = '/' + route + '/%' + slug.charCodeAt(0).toString(16) + slug.slice(1);
      await all(path, 404, 'withdrawn');
      for (const variant of [path.toUpperCase(), encoded, api, api + '/related']) {
        await probe(variant, 'html', 404, 'alternate');
      }
    }
    for (const state of ['down','epoch','exclusions']) {
      await setState(state);
      for (const path of [active, '/developers/hazelight-studios', '/sitemap.xml',
        '/explore', '/browse', active.replace('/game/', '/api/games/')]) {
        await all(path, 503, state);
      }
      await probe(settled[0], 'html', 404, 'known-' + state);
    }
  } finally {
    await setState('good');
  }
  await all(active, 200, 'after');
  return results;
}
