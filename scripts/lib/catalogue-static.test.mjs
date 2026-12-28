import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { stageCatalogueClient } from './catalogue-static.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');

function workspace(t) {
  const base = tmpdir();
  const dir = mkdtempSync(join(base, 'vg-client-'));
  t.after(() => {
    assert.equal(dirname(dir), base);
    rmSync(dir, { recursive: true });
  });
  const dest = join(dir, 'public');
  mkdirSync(dest);
  function graph(name, data = 'ok', path = 'chunks/a.js') {
    const root = join(dir, name);
    mkdirSync(join(root, 'chunks'), { recursive: true });
    writeFileSync(join(root, 'chunks/a.js'), data);
    const manifest = Buffer.from(JSON.stringify([[path, hash(data)]]));
    return { root, manifest, sha256: hash(manifest) };
  }
  return { graph, dest };
}

test('stage matching rollback chunks once and refuse to overwrite a release', t => {
  const { dest, graph } = workspace(t);
  const current = graph('a');
  assert.deepEqual(stageCatalogueClient(dest, [current, graph('previous')]), { files: 1, bytes: 2 });
  assert.throws(() => stageCatalogueClient(dest, [current]), /clean public/);
  assert.equal(readFileSync(join(dest, 'vg-catalogue/_next/static/chunks/a.js'), 'utf8'), 'ok');
});

test('fail closed before publishing conflicting, untrusted or private files', t => {
  const { dest, graph } = workspace(t);
  const current = graph('a');
  for (const [i, path] of ['../a.js', 'chunks/a.js.map', 'game.html', 'chunk.bin', 'page.rsc'].entries()) {
    assert.throws(() => stageCatalogueClient(dest, [graph(String(i), 'ok', path)]), /client path/);
  }
  assert.throws(() => stageCatalogueClient(dest, [{ ...current, sha256: '' }]), /receipt/);
  assert.throws(() => stageCatalogueClient(dest, [current, graph('other', 'changed')]), /Conflicting/);
  assert.throws(() => stageCatalogueClient(dest, [graph('unsafe', 'service_role')]), /Unsafe/);
  writeFileSync(join(current.root, 'chunks/a.js'), 'modified');
  assert.throws(() => stageCatalogueClient(dest, [current]), /digest/);
  assert.deepEqual(readdirSync(dest), []);
});

test('private checkpoint retains client assets only and refuses drift or missing files', async t => {
  const { archiveClient, restoreClient } = await import('./catalogue-client-checkpoint.mjs');
  const { dest, graph } = workspace(t);
  const old = graph('old');
  const prior = archiveClient({ ...old, checked: { client: old.sha256 }, release: { expires: 1 }, paths: ['/game/foo'] });
  assert.equal(prior.paths, undefined);
  const target = join(dirname(dest), 'restored');
  const restored = restoreClient(JSON.parse(JSON.stringify(prior)), target);
  assert.equal(restored.release.expires, 1);
  assert.deepEqual(stageCatalogueClient(dest, [graph('new'), { ...restored, sha256: old.sha256 }]), { files: 1, bytes: 2 });
  assert.throws(() => restoreClient(prior, target));
  assert.throws(() => restoreClient({ ...prior, files: [] }, target + '-missing'), /Incomplete/);
  assert.throws(() => restoreClient({ ...prior, files: ['YQ=='] }, target + '-drift'), /drift/);
  const bad = Buffer.from(JSON.stringify([['../bad.js', hash('ok')]]));
  assert.throws(() => restoreClient({ ...prior, checked: { client: hash(bad) },
    manifest: bad.toString('base64') }, target + '-bad'), /Unexpected client path/);
});
