import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishRun } from './lib/scheduler-logger.mjs';
import { warmPublicPages } from './warm-public-pages.mjs';

const upcoming = 'refresh-upcoming-snapshot';
const players = 'refresh-player-counts';
const trending = 'refresh-trending';
const paths = ['/', '/explore?sort=upcoming', '/calendar', '/sitemap.xml'];

test('only a matching completed job visits its fixed public paths', async () => {
  const send = async () => new Response('ok');
  const pathsFor = async (job, receipt) => (await warmPublicPages(send, job, receipt)).map(row => row.path);
  assert.deepEqual(await pathsFor(players, players), ['/']);
  assert.deepEqual(await pathsFor(trending, trending), ['/']);
  assert.deepEqual(await pathsFor(upcoming, upcoming), paths);
  for (const pair of [[players], [trending, upcoming], [upcoming, players], ['unknown', 'unknown'], ['', ''], []]) {
    assert.deepEqual(await pathsFor(...pair), []);
  }
});

test('visits each page anonymously, survives failures and stops when rate limited', async () => {
  const seen = [];
  const all = await warmPublicPages(async (url, options) => {
    seen.push(url);
    assert.equal(options.redirect, 'manual');
    assert.ok(!options.headers.Cookie && !options.headers.Authorization);
    if (url.endsWith('/calendar')) throw new DOMException('slow', 'TimeoutError');
    return new Response('ok', { headers: { 'x-vercel-cache': 'STALE' } });
  }, upcoming, upcoming);
  assert.deepEqual(seen, paths.map(path => 'https://www.verdict.games' + path));
  assert.equal(all.find(row => row.path === '/calendar').failure, 'TimeoutError');
  assert.equal(all.filter(row => row.status === 200).length, paths.length - 1);
  assert.equal((await warmPublicPages(async () => new Response(null, { status: 429 }), upcoming, upcoming)).length, 1);
});

test('only a finalized successful refresh with changed rows can schedule a warmup', async t => {
  const saved = process.env.GITHUB_ENV;
  const dir = mkdtempSync(join(tmpdir(), 'vg-warm-'));
  const file = join(dir, 'env');
  t.after(() => {
    if (saved === undefined) delete process.env.GITHUB_ENV;
    else process.env.GITHUB_ENV = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.GITHUB_ENV = file;
  writeFileSync(file, '');
  const finish = (options, count = 1) => finishRun(async () => ({count}), 'receipt',
    { rows_updated: 1, publicRefresh: upcoming, ...options });
  await finish({outcome: 'deferred'});
  await finish({error_message: 'failed'});
  await finish({publicRefresh: 'unknown\nOTHER=1'});
  await finish({rows_updated: 0});
  await finish({publicRefresh: undefined});
  await finish({}, 0);
  await assert.rejects(finish({strict: true}, 0), /No open scheduler receipt/);
  assert.equal(readFileSync(file, 'utf8'), '');
  for (const job of [upcoming, players, trending]) await finish({publicRefresh: job, strict: true});
  assert.equal(readFileSync(file, 'utf8'), [upcoming, players, trending].map(job => 'VERDICT_COMPLETED_REFRESH=' + job + '\n').join(''));
  process.env.GITHUB_ENV = dir;
  await finish({strict: true});
});
