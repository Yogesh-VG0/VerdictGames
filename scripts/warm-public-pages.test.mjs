import assert from 'node:assert/strict';
import test from 'node:test';
import { warmPaths, warmPublicPages } from './warm-public-pages.mjs';

test('visits each public page once, survives a failure and stops when rate limited', async () => {
  const seen = [];
  const all = await warmPublicPages(async (url, options) => {
    seen.push(url);
    assert.equal(options.redirect, 'manual');
    assert.ok(!options.headers.Cookie && !options.headers.Authorization);
    if (url.endsWith('/explore')) throw new DOMException('slow', 'TimeoutError');
    return new Response('ok', { headers: { 'x-vercel-cache': 'STALE' } });
  });
  assert.deepEqual(seen, warmPaths.map(path => 'https://www.verdict.games' + path));
  assert.equal(all.find(row => row.path === '/explore').failure, 'TimeoutError');
  assert.equal(all.filter(row => row.status === 200).length, warmPaths.length - 1);
  assert.equal((await warmPublicPages(async () => new Response(null, { status: 429 }))).length, 1);
});
