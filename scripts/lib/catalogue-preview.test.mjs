import { stripTypeScriptTypes } from 'node:module';
import { execFileSync } from 'node:child_process';
import { stageCatalogueAssets, stageCataloguePreview, stageNextTrial } from './catalogue-preview.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const hash = (data) => createHash('sha256').update(data).digest('hex');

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

test('stages just the new release and retains earlier immutable assets for open tabs', (t) => {
  const { graph, dest } = workspace(t);
  const out = join(dest, 'output');
  const paths = ['/game/first', '/developers/studio'];
  const batch = (name, ms) => {
    const g = graph(name);
    const deployment = 'vgcat-' + name.repeat(32);
    const digest = hash(name);
    return {
      ...g,
      paths,
      checked: {
        client: g.sha256,
        digest,
        pathDigest: hash(JSON.stringify([...paths].sort())),
        routes: 2,
        deployment,
      },
      release: {
        active: false,
        files: 2,
        source: digest,
        capturedAt: ms,
        expires: ms + 21600000,
        generation: hash('generation' + name),
        deployment,
      },
    };
  };
  const now = Date.now();
  const next = batch('b', now),
    prev = batch('a', now - 1000);
  assert.throws(() => stageCataloguePreview(out, next, next), /advance/);
  assert.throws(() => stageCataloguePreview(out, prev, next), /advance/);
  assert.throws(
    () => stageCataloguePreview(out, { ...next, paths: ['/game/bad', paths[1]] }),
    /candidate/,
  );
  assert.throws(() => stageCataloguePreview(out, batch('c', now - 21600000)), /candidate/);
  assert.throws(() => stageCataloguePreview(out, { ...next, checked: prev.checked }), /receipt/);
  const copy = {
    ...prev,
    release: { ...prev.release, deployment: next.release.deployment },
    checked: { ...prev.checked, deployment: next.release.deployment },
  };
  assert.throws(() => stageCataloguePreview(out, next, copy), /advance/);
  assert.deepEqual(readdirSync(dest), []);
  assert.throws(
    () =>
      stageCataloguePreview(out, {
        ...next,
        release: { ...next.release, generation: [next.release.generation] },
      }),
    /receipt/,
  );
  const overlay = join(dest, 'trial');
  const inputs = {
    proxy: readFileSync(new URL('../../src/middleware.ts', import.meta.url), 'utf8'),
    configSource: readFileSync(new URL('../../next.config.ts', import.meta.url), 'utf8'),
  };
  assert.throws(() => stageNextTrial(overlay, next, prev, { ...inputs, proxy: '' }), /Unexpected/);
  assert.throws(
    () => stageNextTrial(overlay, next, prev, { ...inputs, configSource: '' }),
    /Unexpected/,
  );
  const staged = stageNextTrial(overlay, next, prev, inputs);
  assert.equal(staged.files, 1);
  for (const file of ['src/middleware.ts', 'src/trial.mjs', 'next.config.ts']) {
    const code = readFileSync(join(overlay, file), 'utf8');
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: file.endsWith('.ts') ? stripTypeScriptTypes(code) : code,
    });
  }
  assert.deepEqual(readdirSync(join(overlay, 'public')), ['vg-catalogue']);
  const trialSource = readFileSync(join(overlay, 'src/trial.mjs'), 'utf8');
  assert(
    trialSource.includes(next.release.generation) && !trialSource.includes(prev.release.generation),
  );
  const proxy = readFileSync(join(overlay, 'src/middleware.ts'), 'utf8');
  assert(
    proxy.indexOf('if (denial) return denial;') < proxy.indexOf('await catalogueTrial(request)'),
  );
  assert(
    proxy.indexOf('await catalogueTrial(request)') < proxy.indexOf('await catalogueAdmission('),
  );
  assert(
    readFileSync(join(overlay, 'next.config.ts'), 'utf8').includes('skipProxyUrlNormalize: true'),
  );
  assert.throws(() => stageNextTrial(overlay, next, prev, inputs), /already exists/);

  const result = stageCataloguePreview(out, next, prev);
  assert.equal(result.files, 1);
  const config = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'));
  assert.equal(config.routes.length, 9);
  const rules = config.routes.filter((r) => r.dest);
  for (const r of rules) {
    assert.equal(r.dest, '/vgbridge');
    for (const key of ['cookie', 'authorization', 'x-vg-origin', 'next-action', 'range'])
      assert(r.missing.some((x) => x.key === key));
    assert(
      r.has.some(
        (x) => x.key === 'x-vg-catalogue-trial' && x.value === '^' + next.release.deployment + '$',
      ),
    );
  }
  const source = readFileSync(join(out, 'functions/vgbridge.func/index.js'), 'utf8');
  assert(source.includes(next.release.generation) && !source.includes(prev.release.generation));
  assert.throws(() => stageCataloguePreview(out, next, prev), /exists/);
  const client = join(dest, 'client');
  assert.throws(() => stageCatalogueAssets(client, next, copy), /advance/);
  const assets = stageCatalogueAssets(client, next, prev);
  assert.deepEqual(assets, { files: 1, bytes: 2, current: next.checked.client, previous: prev.checked.client });
  assert.deepEqual(readdirSync(client).sort(), ['public', 'wrangler.json']);
  assert.deepEqual(readdirSync(join(client, 'public')).sort(), ['_headers', 'vg-catalogue']);
  const cfg = JSON.parse(readFileSync(join(client, 'wrangler.json'), 'utf8'));
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.preview_urls, false);
  assert.equal(cfg.main, undefined);
  assert.equal(cfg.routes, undefined);
  assert.equal(cfg.assets.not_found_handling, 'none');
  assert.match(readFileSync(join(client, 'public/_headers'), 'utf8'), /immutable/);
  assert.throws(() => stageCatalogueAssets(client, next), /exists/);
});
