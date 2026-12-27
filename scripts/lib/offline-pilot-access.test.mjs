import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { offlinePilotAccess } from './offline-pilot-access.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const audience = '1'.repeat(64);
const allowed = { access: { aud: audience } };
const path = '/_next/static/immutable/chunks/a.js';
const cookie = 'CF_Authorization=local.fixture.only';
function setup(capturedAt = Date.now() - 500) {
  const scope = { index: {}, capturedAt, audience, files: { [path]: { length: 4, sha: sha('body') } } };
  const worker = offlinePilotAccess(scope);
  const env = {
    GENERATION: sha(JSON.stringify([catalogueRevision, capturedAt, {}])),
    ASSETS: { fetch() { throw Error('Unexpected asset lookup'); } },
  };
  const send = (ctx, headers = {}, url = path, method = 'GET') =>
    worker.fetch(new Request('https://pilot.invalid' + url, { headers, method }), env, ctx);
  return { env, send, scope };
}

test('requires platform admission for pages, chunks, and private packs', async () => {
  const { send, scope } = setup();
  assert.throws(() => offlinePilotAccess({ ...scope, audience: '' }));
  const headers = { cookie, 'cf-access-jwt-assertion': 'fixture', 'x-access-aud': audience };
  for (const ctx of [undefined, {}, { access: { aud: 'wrong' } }]) {
    for (const url of [path, '/game/example', '/pack.bin']) {
      const res = await send(ctx, headers, url);
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(await res.text(), '');
    }
  }
});

test('only public build assets pass, credentials never reach storage', async () => {
  const { send, env } = setup();
  let calls = 0;
  env.ASSETS.fetch = (url, opts) => {
    calls++;
    assert.equal(url, 'https://pilot.invalid' + path);
    assert.equal(opts.headers, undefined);
    return new Response('body');
  };
  for (const headers of [{ cookie: cookie + '; session=test' }, { cookie: cookie + '; ' + cookie },
    { cookie: 'session=test' }, { authorization: 'Bearer x' }, { range: 'bytes=0-1' }, { 'next-action': '1' }])
    assert.equal((await send(allowed, headers)).status, 503);
  for (const url of ['/pack.bin', path + '.map', '/_next/static/other.js'])
    assert.equal((await send(allowed, {}, url)).status, 404);
  assert.equal(calls, 0);
  const res = await send(allowed, { cookie, 'cf-access-jwt-assertion': 'fixture' }, path + '?ignored');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'body');
  assert.equal(res.headers.get('cdn-cache-control'), 'no-store');
  assert.equal(await (await send(allowed, {}, path, 'HEAD')).text(), '');
  env.GENERATION = 'other';
  assert.equal((await send(allowed)).status, 503);
  assert.equal(calls, 2);
});

test('rejects expiry, clock skew, corrupt assets and upstream cookies', async () => {
  const { env, send } = setup();
  for (const offset of [-21600001, 60000]) {
    const fixture = setup(Date.now() + offset);
    fixture.env.ASSETS.fetch = () => new Response('body');
    assert.equal((await fixture.send(allowed)).status, 503);
  }
  for (const response of [new Response('bod'), new Response('body!'), new Response('b0dy'),
    new Response('body', { headers: { 'set-cookie': 'a=b' } })]) {
    env.ASSETS.fetch = () => response;
    const res = await send(allowed);
    assert.equal(res.status, 503);
    assert.equal(await res.text(), '');
  }
});
