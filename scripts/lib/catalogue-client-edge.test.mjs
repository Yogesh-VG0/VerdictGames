import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { withBrowserAssets } from './catalogue-client-edge.mjs';

const path = 'chunks/ready.js';
const url = 'https://www.verdict.games/vg-catalogue/_next/static/';
const bytes = Buffer.from('browser module');
const files = { [path]: [createHash('sha256').update(bytes).digest('hex'), bytes.length] };
const worker = withBrowserAssets({ fetch() { throw Error('Unexpected delegation'); } }, files);
const serve = (response, name = path, method = 'GET') => worker.fetch(new Request(url + name, {
  method, headers: { cookie: 'private', range: 'bytes=0-2' },
}), { ASSETS: { fetch(target, init) {
  assert.equal(target, 'https://pilot.invalid/vg-catalogue/_next/static/' + path);
  assert.deepEqual(init.headers, { 'accept-encoding': 'identity' });
  return response;
} } });

test('a private binding returns only verified immutable browser bytes without requiring Content-Length', async () => {
  const result = await serve(new Response(bytes), path + '?dpl=abc');
  assert.equal(result.status, 200);
  assert.equal(await result.text(), bytes.toString());
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  const head = await serve(new Response(bytes), path, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  for (const name of ['missing.js', 'a'.repeat(64) + '.bin', 'private.json', 'chunks/%2e%2e%2fprivate.json']) {
    assert.equal((await serve(new Response(bytes), name)).status, 404);
  }
  assert.equal((await serve(new Response(bytes), path, 'POST')).status, 404);
});

test('partial, corrupted, redirected or unavailable browser assets never become cacheable', async () => {
  for (const res of [new Response('a'), new Response(Buffer.alloc(bytes.length)),
    new Response(Buffer.alloc(bytes.length+1)), new Response(null, { status: 503 }),
    new Response(bytes, { headers: { 'set-cookie': 'bad' } }), Response.redirect(url + path)]) {
    const result = await serve(res);
    assert.equal(result.status, 503);
    assert.equal(result.body, null);
    assert.match(result.headers.get('cache-control'), /no-store/);
  }
});
