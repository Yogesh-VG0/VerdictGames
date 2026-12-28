import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { packGameSelection } from './catalogue-selection.mjs';
import { compileCatalogueRoutes } from './catalogue-routes.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));

// Offline compilation only. The caller supplies an independently inspected build,
// admitted inventory (excluding live-only games) and its sealed document reader.
// No credentials, publication or renewal of the original snapshot timestamp.
export async function compileCatalogueBuild({
  nextDir, inventory, members, documents, inspectedPaths, revision, capturedAt,
  deployment, inputDigests, staticCount, withdrawn,
}) {
  assert.equal(revision, catalogueRevision, 'Wrong visibility epoch');
  assert.match(deployment, /^vgcat-[a-f0-9]{32}$/);
  assert.equal(typeof withdrawn, 'function');
  assert(inputDigests.length >= 2 && inputDigests.every(d => /^[a-f0-9]{64}$/.test(d)));
  const ids = new Map(inventory.map(({ slug, id }) => ['/game/' + slug, id]));
  assert.equal(ids.size, inventory.length);
  assert.equal(new Set(ids.values()).size, ids.size);
  const paths = [...ids.keys(), ...Object.keys(members).map(k => '/developers/' + k)].sort();
  assert(paths.length && Number.isSafeInteger(staticCount) && staticCount > 0 &&
    paths.length + staticCount <= 20000, 'Asset budget exceeded');
  assert.deepEqual([...inspectedPaths].sort(), paths, 'Incomplete build inventory');
  const blocked = path => withdrawnCatalogueFallback(path) || withdrawn(path);
  for (const path of paths) {
    assert(/^\/(game\/[a-z0-9-]{1,100}|developers\/[a-z0-9_-]{1,150})$/.test(path) &&
      !blocked(path), 'Invalid or withdrawn route');
  }

  const manifest = json(join(nextDir, 'prerender-manifest.json')).routes;
  const app = join(nextDir, 'server', 'app');
  function load(file) {
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.size > 0 && stat.size <= 2097152, 'Invalid rendered file');
    const bytes = readFileSync(file);
    assert(!bytes.includes('.verdict-build') && !inputDigests.includes(hash(bytes)), 'Private build input');
    return bytes;
  }

  const assets = new Map();
  const index = {};
  for (const path of paths) {
    const [, family, slug] = path.split('/');
    const prefix = '/' + family;
    const base = join(app, family, slug);
    const route = manifest[path];
    assert(route?.initialRevalidateSeconds === 21600 && route.srcRoute === prefix + '/[slug]' &&
      route.dataRoute === path + '.rsc', 'Invalid prerender route');
    const parts = ['/_tree', '/_head', '/_index', prefix, prefix + '/$d$slug', prefix + '/$d$slug/__PAGE__'];
    const meta = json(base + '.meta');
    assert.equal(meta.headers['x-nextjs-prerender'], '1');
    assert.deepEqual([...meta.segmentPaths].sort(), [...parts].sort());
    const bodies = [load(base + '.html'), load(base + '.rsc'),
      ...parts.map(seg => load(base + '.segments' + seg + '.segment.rsc'))];
    const html = bodies[0].toString();
    assert.equal(bodies[0].length, route.htmlSize);
    assert(html.includes('rel="canonical" href="https://www.verdict.games' + path + '"') &&
      html.includes('data-dpl-id="' + deployment + '"') && !/<meta name="robots"[^>]*noindex/i.test(html) &&
      ['og:title', 'og:image', 'og:url'].every(tag => html.includes('property="' + tag + '"')),
    'Missing catalogue metadata');
    const lengths = bodies.map(b => b.length);
    assert(lengths.reduce((a, b) => a + b) <= 2097152);
    const compressed = bodies.map(b => gzipSync(b, { level: 6 }));
    const offsets = [0];
    for (const b of compressed) offsets.push(offsets.at(-1) + b.length);
    let pack = Buffer.concat(compressed);
    let entry = { encoding: 'gzip', lengths, sha: hash(pack), length: pack.length,
      parts: ['html', 'flight', ...parts], offsets };
    if (ids.has(path)) {
      const id = ids.get(path);
      assert(typeof id === 'string' && id && bodies[0].includes(id) && bodies[1].includes(id), 'Game identity mismatch');
      const row = await documents.read(slug);
      ({ pack, entry } = packGameSelection({ path, entry, file: pack, row, id, deployment,
        readPicker(name) {
          const picker = load(join(app, 'compare', name + '.html'));
          assert(picker.toString().replaceAll('<!-- -->', '').includes('Choose a second game'));
          return picker;
        },
      }));
    }
    index[path] = entry;
    assets.set('/' + entry.sha + '.bin', pack);
  }
  const generation = hash(JSON.stringify([revision, capturedAt, index]));
  const lookup = compileCatalogueRoutes({ index, assets, revision, capturedAt, generation,
    deployment, studioMembers: members, withdrawn: blocked });
  return { index, assets, generation, capturedAt, revision, deployment, ...lookup };
}
