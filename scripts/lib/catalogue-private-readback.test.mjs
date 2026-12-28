import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readPrivateDocument } from './catalogue-private-readback.mjs';

test('isolated receipt checks the served document and rejects a successful origin fallback', async () => {
  const generation = 'd'.repeat(64), deployment = 'vgcat-' + '1'.repeat(32);
  const env = { LEDGER: {}, VERDICT_VISIBILITY_ACCESS: 'fixture', ACTIVE_GENERATION: generation,
    PUBLIC_GENERATION: generation, FLIGHT_GENERATION: generation, CLIENT_SHA256: 'client' };
  const expected = { generation, deployment, client: 'client', expires: 100 };
  let calls = 0;
  const fetch = async req => {
    calls++;
    const headers = { 'content-encoding': 'gzip', 'content-type': 'text/html; charset=utf-8',
      'server-timing': 'verdict-pilot;desc="' + generation + '"', 'cache-control': 'private, no-store',
      'x-nextjs-deployment-id': deployment };
    const html = '<html data-dpl-id="' + deployment + '"><link rel="canonical" href="' + req.url +
      '"><script src="/vg-catalogue/_next/static/chunks/a.js"></script></html>';
    return new Response(gzipSync(html), { headers });
  };
  const check = (fn = fetch, family = 'game', bindings = env, time = () => 1) =>
    readPrivateDocument({ fetch: fn }, bindings, {}, expected, family, time);
  await assert.rejects(check(fetch, 'search'));
  await assert.rejects(check(fetch, 'game', { ...env, ACTIVE_GENERATION: 'off' }));
  await assert.rejects(check(fetch, 'game', env, () => 100));
  assert.equal(calls, 0);
  assert.equal((await check()).path, '/game/portal-2');
  assert.equal((await check(fetch, 'developers')).path, '/developers/wooden-crow');
  await assert.rejects(check(async req => {
    const r = await fetch(req);
    r.headers.set('x-vercel-id', 'origin');
    return r;
  }));
  await assert.rejects(check(async req => new Response(gzipSync('partial'), { headers: (await fetch(req)).headers })));
  await assert.rejects(check(async () => new Response(null, { status: 503 })));
  let now = 0;
  await assert.rejects(check(fetch, 'game', env, () => now++ ? 101 : 0));
});
