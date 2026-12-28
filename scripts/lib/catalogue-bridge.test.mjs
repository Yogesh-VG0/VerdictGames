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
    assert.equal(url, 'https://verdictgames-catalogue-release.yogeshvadivel456.workers.dev' + path);
    assert.equal(o.headers.get('x-vg-origin'), process.env.VERDICT_CATALOGUE_ORIGIN_KEY);
    assert(!o.headers.has('x-vercel-protection-bypass'));
    assert.equal(o.redirect, 'manual');
    return new Response('body', {
      headers: {
        'x-nextjs-deployment-id': deployment,
        'content-type': 'text/html',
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
  assert.equal((await request({ 'x-vercel-protection-bypass': 'test' })).status, 200);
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
      headers: { ...headers, 'cache-control': 'private, no-store' },
    });
  assert.equal((await request(headers, path, 'HEAD')).status, 204);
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
