import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileCatalogueBuild } from './catalogue-build.mjs';

test('only package complete inspected prerenders with matching inventory and ledger', async t => {
  const nextDir = mkdtempSync(join(tmpdir(), 'catalogue-'));
  t.after(() => rmSync(nextDir, { recursive: true, force: true }));
  const path = '/game/example';
  const base = join(nextDir, 'server/app/game/example');
  const deployment = 'vgcat-' + 'a'.repeat(32);
  const row = { id: 'game-id', slug: 'example', is_adult: false, release_status: 'CANCELLED' };
  const input = { nextDir, deployment, members: {}, inventory: [row], inspectedPaths: [path],
    documents: { read: async () => row }, revision: catalogueRevision, capturedAt: 1234,
    inputDigests: ['a'.repeat(64), 'b'.repeat(64)], staticCount: 27, withdrawn: () => false };
  const segmentPaths = ['/_tree', '/_head', '/_index', '/game', '/game/$d$slug', '/game/$d$slug/__PAGE__'];
  mkdirSync(base + '.segments/game/$d$slug', { recursive: true });
  const html = '<link rel="canonical" href="https://www.verdict.games/game/example">' +
    '<html data-dpl-id="' + deployment + '">game-id' +
    ['title', 'image', 'url'].map(tag => '<meta property="og:' + tag + '">').join('');
  writeFileSync(base + '.html', html);
  writeFileSync(base + '.rsc', row.id);
  writeFileSync(base + '.meta', JSON.stringify({ headers: { 'x-nextjs-prerender': '1' }, segmentPaths }));
  writeFileSync(join(nextDir, 'prerender-manifest.json'), JSON.stringify({ routes: {
    [path]: { htmlSize: html.length, initialRevalidateSeconds: 21600, srcRoute: '/game/[slug]', dataRoute: path + '.rsc' },
  } }));
  for (const seg of segmentPaths) writeFileSync(base + '.segments' + seg + '.segment.rsc', seg);
  const built = await compileCatalogueBuild(input);
  assert.equal(built.capturedAt, 1234);
  assert.equal(built.index[path].parts.length, 8);
  assert.equal(built.assets.size, 1);
  const reject = (patch, reason) => assert.rejects(compileCatalogueBuild({ ...input, ...patch }), reason);
  await reject({ revision: catalogueRevision.split('.')[1] }, /epoch/);
  await reject({ inspectedPaths: [] }, /Incomplete/);
  await reject({ staticCount: 20000 }, /budget/);
  await reject({ withdrawn: () => true }, /withdrawn/);
  await reject({ deployment: 'vgcat-' + 'f'.repeat(32) }, /metadata/);
  await reject({ documents: { read: async () => ({ ...row, id: 'other' }) } }, /Unverified/);
  await reject({ documents: { read: async () => ({ ...row, release_status: null }) } }, /ENOENT/);
  writeFileSync(base + '.rsc', 'other-id');
  await reject({}, /identity/);
  writeFileSync(base + '.rsc', '.verdict-build');
  await reject({}, /Private/);
});
