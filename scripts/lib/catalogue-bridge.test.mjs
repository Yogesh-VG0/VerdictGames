import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createPreviewBridge } from './catalogue-bridge.mjs';
test('preview credentials stay inside the bridge and session requests never reach the Worker', async (t) => {
  const deployment = 'vgcat-' + '4'.repeat(32),
    generation = '5'.repeat(64);
  const path = '/game/example',
    trial = { 'x-vg-catalogue-trial': deployment };
  const request = (h = {}, route = path, method = 'GET') =>
    bridge(new Request('https://private.invalid' + route, { headers: { ...trial, ...h }, method }));
  let n = 0;
  let send = async (url, o) => {
    n++;
    assert.equal(
      url,
      'https://verdictgames-catalogue-release.yogeshvadivel456.workers.dev/internal/catalogue',
    );
    assert.equal(o.method, 'POST');
    assert.deepEqual(JSON.parse(o.body), [
      path,
      deployment,
      generation,
      'doc',
      null,
      null,
      'identity',
    ]);
    assert.equal(o.headers.get('x-vg-origin'), process.env.VERDICT_CATALOGUE_ORIGIN_KEY);
    assert(!o.headers.has('x-vercel-protection-bypass'));
    assert.equal(o.redirect, 'manual');
    return new Response('body', {
      headers: {
        'x-nextjs-deployment-id': deployment,
        'content-type': 'text/html',
        'server-timing': 'verdict-pilot;desc="' + generation + '"',
        'cache-control': 'private, no-store',
      },
    });
  };
  const bridge = createPreviewBridge({ deployment, generation, paths: [path] }, (...args) =>
    send(...args),
  );
  assert.throws(() => createPreviewBridge({ deployment, generation, paths: ['//bad.example'] }));
  assert.throws(() => createPreviewBridge({ deployment, generation, paths: [path, path] }));
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { ...env, VERCEL_ENV: 'production' };
  delete process.env.VERDICT_CATALOGUE_ORIGIN_KEY;
  assert.equal((await request()).status, 404);
  process.env.VERCEL_ENV = 'preview';
  assert.equal((await request()).status, 503);
  process.env.VERDICT_CATALOGUE_ORIGIN_KEY = crypto.randomBytes(32).toString('hex');
  for (const k of [
    'authorization',
    'cookie',
    'next-action',
    'range',
    'x-vg-origin',
    'x-prerender-revalidate',
    'x-http-method-override',
    'x-middleware-subrequest',
  ])
    assert.equal((await request({ [k]: 'a' })).status, 404);
  for (const p of ['/vgbridge', '/game/missing', '/api/auth/me'])
    assert.equal((await request({}, p)).status, 404);
  assert.equal((await request({ rsc: '1', 'x-deployment-id': 'wrong' })).status, 409);
  assert.equal(
    (
      await request({
        'x-vg-readiness': crypto
          .createHash('sha256')
          .update(process.env.VERDICT_CATALOGUE_ORIGIN_KEY)
          .digest('hex'),
      })
    ).status,
    204,
  );
  assert.equal(n, 0);
  const doc = await request({ 'x-vercel-protection-bypass': 'test' });
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('server-timing'), 'verdict-pilot;desc="' + generation + '"');
  assert.equal(n, 1);
  send = async () => new Response('leak', { headers: { 'set-cookie': 'test=1' } });
  assert.equal((await request()).status, 503);
  const headers = {
    'x-verdict-history': crypto.randomUUID(),
    'x-verdict-pilot-generation': generation,
  };
  send = async () =>
    new Response(null, {
      status: 204,
      headers: {
        ...headers,
        'x-verdict-revision': '4.' + 'b'.repeat(64),
        'cache-control': 'private, no-store',
      },
    });
  const restored = await request(headers, path, 'HEAD');
  assert.equal(restored.status, 204);
  assert.equal(restored.headers.get('x-verdict-revision'), '4.' + 'b'.repeat(64));
  assert.equal(
    (await request({ ...headers, 'x-verdict-pilot-generation': '0'.repeat(64) }, path, 'HEAD'))
      .status,
    503,
  );
  send = async () =>
    new Response('payload', {
      headers: {
        'content-type': 'text/x-component',
        'x-nextjs-deployment-id': deployment,
        'cache-control': 'private, no-store',
      },
    });
  const flight = await request({ rsc: '1', 'x-deployment-id': deployment }, path + '?_rsc=abc');
  assert.equal(flight.headers.get('x-robots-tag'), 'noindex');
  assert.equal(await flight.text(), 'payload');
  assert.equal((await request()).status, 503);
  send = async () => {
    throw Error('offline');
  };
  assert.equal((await request()).status, 503);
  for (const stage of ['input', 'unknown']) {
    send = async () =>
      new Response('private', {
        status: 404,
        headers: { 'cache-control': 'private, no-store', 'x-vg-stage': stage },
      });
    const failure = await request();
    assert.equal(failure.status, 503);
    assert.equal(failure.headers.get('x-vg-bridge'), stage === 'input' ? 'denied-input' : 'denied');
    assert.equal(await failure.text(), '');
  }
});

import { createCatalogueOrigin } from './catalogue-origin.mjs';

test('fixed RPC only reconstructs approved versions and explicit representation fields', async (t) => {
  const deployment = 'vgcat-' + '3'.repeat(32),
    generation = 'a'.repeat(64),
    path = '/developers/studio';
  const key = crypto.randomBytes(32).toString('hex');
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { ...env, VERCEL_ENV: 'preview', VERDICT_CATALOGUE_ORIGIN_KEY: key };
  const bindings = { CATALOGUE_ORIGIN_KEY: key, APPROVED_GENERATION: generation };
  const received = [];
  const origin = createCatalogueOrigin({
    deployment,
    generation,
    index: { [path]: 1 },
    expires: Date.now() + 60000,
    dispatch: async (req) => {
      received.push(req);
      return new Response('flight', {
        headers: {
          'content-type': 'text/x-component',
          'cache-control': 'private, no-store',
          'x-nextjs-deployment-id': deployment,
        },
      });
    },
  });
  const endpoint =
    'https://verdictgames-catalogue-release.yogeshvadivel456.workers.dev/internal/catalogue';
  const bridge = createPreviewBridge({ deployment, generation, paths: [path] }, (url, opts) => {
    assert.equal(url, endpoint);
    assert.deepEqual([...opts.headers.keys()], ['accept-encoding', 'content-type', 'x-vg-origin']);
    return origin.fetch(new Request(url, opts), bindings);
  });
  const r = await bridge(
    new Request('https://preview.invalid' + path + '?_rsc=aB2', {
      headers: {
        'x-vg-catalogue-trial': deployment,
        'x-deployment-id': deployment,
        rsc: '1',
        'next-router-segment-prefetch': '/_head',
        'x-vercel-protection-bypass': 'ignored',
      },
    }),
  );
  assert.equal(await r.text(), 'flight');
  assert.equal(received[0].url, 'https://www.verdict.games' + path);
  assert.deepEqual(
    [...received[0].headers.keys()],
    ['next-router-segment-prefetch', 'rsc', 'x-deployment-id'],
  );
  const ask = (body, extra = {}) =>
    origin.fetch(
      new Request(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vg-origin': key, ...extra },
        body: JSON.stringify(body),
      }),
      bindings,
    );
  const doc = [path, deployment, generation, 'doc', null, null, 'identity'];
  for (const headers of [
    { 'x-vg-origin': '0'.repeat(64) },
    { cookie: 'a=b' },
    { authorization: 'a' },
  ])
    assert.equal((await ask(doc, headers)).status, 404);
  for (const [i, v] of [
    [0, '/game/other'],
    [3, 'POST'],
    [4, '/_head'],
    [5, 'bad'],
    [6, 'br'],
  ])
    assert.equal((await ask(doc.with(i, v))).status, 404);
  for (const i of [1, 2]) assert.equal((await ask(doc.with(i, 'stale'))).status, 503);
  assert.equal(received.length, 1);
});

test('Next retains private and incompatible requests and never retries an origin denial', async (t) => {
  const { createNextTrial } = await import('./catalogue-bridge.mjs');
  const restore = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERDICT_CATALOGUE_ORIGIN_KEY: process.env.VERDICT_CATALOGUE_ORIGIN_KEY,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(restore)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.VERCEL_ENV = 'preview';
  process.env.VERDICT_CATALOGUE_ORIGIN_KEY = '7'.repeat(64);
  const deployment = 'vgcat-' + '1'.repeat(32);
  const path = '/game/preview';
  const config = { deployment, paths: [path], generation: '2'.repeat(64) };
  let count = 0;
  const send = async () => {
    count++;
    return new Response(null, { status: 503, headers: { 'cache-control': 'private, no-store' } });
  };
  const trial = createNextTrial(config, Date.now() + 60000, send);
  const req = (headers = {}, suffix = '', method = 'GET') =>
    new Request('https://private.invalid' + path + suffix, {
      method,
      headers: { 'x-vg-catalogue-trial': deployment, ...headers },
    });
  for (const key of [
    'cookie',
    'authorization',
    'next-action',
    'range',
    'x-vg-origin',
    'x-prerender-revalidate',
    'x-http-method-override',
    'x-middleware-subrequest',
    'next-url',
    'next-router-state-tree',
    'next-router-prefetch',
    'next-router-segment-prefetch',
    'x-deployment-id',
  ]) {
    assert.equal(await trial(req({ [key]: 'canary' })), null, key);
  }
  const flight = { rsc: '1', 'x-deployment-id': deployment };
  for (const request of [
    req({}, '?rawgId=9'),
    req({}, '/more'),
    req({}, '', 'POST'),
    req({}, '', 'HEAD'),
    req({ rsc: '1' }),
    req(flight, '?_rsc=x&extra=1'),
    req({ 'x-vg-catalogue-trial': 'old' }),
  ]) {
    assert.equal(await trial(request), null);
  }
  const expired = createNextTrial(config, Date.now() - 1, send);
  const history = {
    'x-verdict-history': crypto.randomUUID(),
    'x-verdict-pilot-generation': config.generation,
  };
  const ordinary = { 'x-verdict-history': crypto.randomUUID() };
  for (const headers of [
    ordinary,
    { ...ordinary, cookie: 'private' },
    { ...ordinary, authorization: 'Bearer test' },
  ]) {
    assert.equal(await trial(req(headers, '', 'HEAD')), null);
    assert.equal(await expired(req(headers, '', 'HEAD')), null);
  }
  const stale = { ...history, 'x-verdict-pilot-generation': 'f'.repeat(64) };
  assert.equal((await trial(req(stale, '', 'HEAD'))).status, 503);
  assert.equal(await expired(req()), null);
  assert.equal((await expired(req(history, '', 'HEAD'))).status, 503);
  assert.equal((await trial(req({ ...history, cookie: 'private' }, '', 'HEAD'))).status, 503);
  process.env.VERCEL_ENV = 'production';
  assert.equal(await trial(req()), null);
  assert.equal(count, 0);
  process.env.VERCEL_ENV = 'preview';
  for (const request of [req(), req(flight, '?_rsc=x'), req(history, '', 'HEAD')]) {
    const result = await trial(request);
    assert.equal(result.status, 503);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(count, 3);
});

test('native browser trials require the preview generation and preserve restoration metadata', async (t) => {
  const { createNextTrial } = await import('./catalogue-bridge.mjs');
  const saved = { ...process.env };
  const keys = [
    'VERCEL_ENV',
    'VERDICT_CATALOGUE_ORIGIN_KEY',
    'VERDICT_CATALOGUE_BROWSER_GENERATION',
  ];
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const generation = '6'.repeat(64),
    deployment = 'vgcat-' + '7'.repeat(32),
    path = '/game/example';
  const marker = 'verdict-pilot;desc="' + generation + '"',
    revision = '4.' + 'b'.repeat(64);
  let valid = true,
    calls = 0;
  const trial = createNextTrial(
    { generation, deployment, paths: [path] },
    Date.now() + 60000,
    async (_, init) => {
      calls++;
      const [, , , kind, , nonce] = JSON.parse(init.body);
      const headers = { 'cache-control': 'private, no-store' };
      if (kind === 'history')
        return new Response(null, {
          status: 204,
          headers: {
            ...headers,
            'x-verdict-pilot-generation': generation,
            'x-verdict-history': nonce,
            ...(valid ? { 'x-verdict-revision': revision } : {}),
          },
        });
      return new Response('ok', {
        headers: {
          ...headers,
          'content-type': 'text/html',
          'x-nextjs-deployment-id': deployment,
          'server-timing': valid ? marker : 'verdict-pilot;desc="wrong"',
        },
      });
    },
  );
  const req = (headers = {}, method = 'GET') =>
    new Request('https://private.invalid' + path, { headers, method });
  process.env.VERCEL_ENV = 'preview';
  process.env.VERDICT_CATALOGUE_ORIGIN_KEY = '9'.repeat(64);
  delete process.env.VERDICT_CATALOGUE_BROWSER_GENERATION;
  assert.equal(await trial(req()), null);
  process.env.VERDICT_CATALOGUE_BROWSER_GENERATION = '0'.repeat(64);
  assert.equal(await trial(req()), null);
  process.env.VERDICT_CATALOGUE_BROWSER_GENERATION = generation;
  for (const key of ['cookie', 'authorization', 'x-vg-catalogue-trial'])
    assert.equal(await trial(req({ [key]: 'other' })), null);
  process.env.VERCEL_ENV = 'production';
  assert.equal(await trial(req()), null);
  assert.equal(calls, 0);
  process.env.VERCEL_ENV = 'preview';
  assert.equal((await trial(req())).headers.get('server-timing'), marker);
  const history = req(
    { 'x-verdict-history': crypto.randomUUID(), 'x-verdict-pilot-generation': generation },
    'HEAD',
  );
  assert.equal((await trial(history)).headers.get('x-verdict-revision'), revision);
  valid = false;
  assert.equal((await trial(req())).status, 503);
  assert.equal((await trial(history)).status, 503);
  assert.equal(calls, 4);
});
