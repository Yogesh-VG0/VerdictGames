import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSlot, slots } from "../ops/maintenance-cron/slots.mjs";
import { scheduledPaths, warmPaths, warmPublicPages } from './warm-public-pages.mjs';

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

test('all scheduled turns cover discovery, admissions and staggered sitemap retries within budget', () => {
  const counts = Object.fromEntries(warmPaths.map(path => [path, 0]));
  let turns = 0;
  const start = Date.parse('2027-01-01T00:00:00Z');
  for (let at = start; at < start + 86400000; at += 60000) {
    for (const [cron, [job]] of Object.entries(slots)) {
      if (!['refresh-player-counts', 'refresh-upcoming-snapshot', 'refresh-trending'].includes(job)
          || !matchesSlot(cron, at)) continue;
      turns++;
      const paths = scheduledPaths(new Date(at).toISOString());
      assert.deepEqual([...new Set(paths)], paths);
      assert.ok(paths.includes('/'));
      if (job === 'refresh-upcoming-snapshot') assert.deepEqual(paths, warmPaths);
      const hour = new Date(at).getUTCHours();
      if (job === 'refresh-trending' || hour % 6 === 1) assert.ok(paths.includes('/explore'));
      if (hour % 6 >= 4) assert.ok(paths.includes('/sitemap.xml'));
      for (const path of paths) counts[path]++;
    }
  }
  assert.equal(turns, 30);
  assert.deepEqual(Object.values(counts), [30, 16, 16, 16, 16, 4, 12]);
});

test('invalid slots send nothing and routine player slots only visit Home', async () => {
  const urls = [];
  const send = async url => { urls.push(url); return new Response('ok'); };
  for (const slot of ['', 'https://example.org', '2026-02-31T03:13:00.000Z', '2026-12-26T06:47:00.000Z']) {
    await assert.rejects(warmPublicPages(send, slot));
  }
  await warmPublicPages(send, '2026-12-26T03:13:00.000Z');
  assert.deepEqual(urls, ['https://www.verdict.games/']);
});
