import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { verifyStudioDocument } from './complete-studio-routes.mjs';
import { decodeCatalogueRoute } from './catalogue-row.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maxBytes = 2 * 1024 * 1024;

export { decodeCatalogueRoute };

// Call only with an independently verified, visibility-approved inventory.
// Reconstruct the full generation before uploading the smaller lookup.
export function compileCatalogueRoutes({ index, assets, revision, capturedAt, generation, deployment, studioMembers, withdrawn }) {
  const paths = Object.keys(index);
  if (!paths.length || paths.length > 20_000 || assets.size !== paths.length ||
      !Number.isSafeInteger(capturedAt) || capturedAt <= 0 || !/^[1-9]\d*\.[0-9a-f]{64}$/.test(revision) ||
      typeof withdrawn !== 'function') throw Error('Invalid catalogue release');

  const table = Object.create(null);
  const parts = [];
  const referenced = new Set();
  for (const path of paths) {
    if (!/^\/(game|developers)\/[a-z0-9_-]{1,150}$/.test(path) || withdrawn(path)) {
      throw Error('Unexpected catalogue route');
    }
    const prefix = '/' + path.split('/')[1];
    const expected = ['html', 'flight', '/_tree', '/_head', '/_index', prefix,
      prefix + '/$d$slug', prefix + '/$d$slug/__PAGE__'];
    const entry = index[path];
    if (entry.parts?.length === 9 && /^\/game\/[a-z0-9-]{1,100}$/.test(path)) expected.push('picker');
    const count = expected.length;
    if (entry.encoding !== 'gzip' || JSON.stringify(entry.parts) !== JSON.stringify(expected) ||
        !Array.isArray(entry.offsets) || entry.offsets.length !== count + 1 || entry.offsets[0] !== 0 ||
        entry.offsets.at(-1) !== entry.length || !Array.isArray(entry.lengths) || entry.lengths.length !== count ||
        !entry.lengths.every(n => Number.isSafeInteger(n) && n > 0) ||
        entry.lengths.reduce((a, b) => a + b, 0) > maxBytes) throw Error('Unexpected catalogue segments');
    const key = '/' + entry.sha + '.bin';
    const file = assets.get(key);
    if (!Buffer.isBuffer(file) || file.length !== entry.length || file.length > maxBytes ||
        referenced.has(key) || hash(file) !== entry.sha) throw Error('Unverified catalogue file');
    referenced.add(key);
    const sizes = [];
    let studioHtml;
    for (let i = 0; i < count; i++) {
      const start = entry.offsets[i], end = entry.offsets[i + 1];
      if (!Number.isSafeInteger(end) || end <= start || end > file.length) throw Error('Invalid catalogue offsets');
      const body = gunzipSync(file.subarray(start, end), { maxOutputLength: entry.lengths[i] });
      if (body.length !== entry.lengths[i]) throw Error('Invalid catalogue body');
      if (studioMembers && prefix === '/developers') {
        const slug = path.slice(prefix.length + 1);
        if (!Object.hasOwn(studioMembers, slug)) throw Error('Unqualified studio route');
        if (i === 0) studioHtml = body;
        if (i === 1 || i === 7) verifyStudioDocument(slug, studioMembers[slug], studioHtml, body);
      }
      if (i === 8) verifyPicker(path, body, deployment);
      sizes.push(end - start);
    }
    let type = parts.findIndex(p => p[5] === prefix && p.length === count);
    if (type === -1) type = parts.push(expected) - 1;
    table[path] = JSON.stringify([entry.sha, type, ...sizes, ...entry.lengths]);
  }
  const reconstructed = Object.fromEntries(paths.map(path => [path, decodeCatalogueRoute(table[path], parts)]));
  if (hash(JSON.stringify([revision, capturedAt, reconstructed])) !== generation ||
      JSON.stringify(index) !== JSON.stringify(reconstructed)) throw Error('Catalogue generation mismatch');
  return { table, parts };
}

// Use only with an independently inspected static build. Append before
// signing the new generation. Never expose the build-only /compare/:slug.
export function appendCataloguePicker(path, entry, file, html, deployment) {
  const slug = path.match(/^\/game\/([a-z0-9-]{1,100})$/)?.[1];
  if (!slug || !/^vgcat-[a-f0-9]{32}$/.test(deployment) ||
      entry.parts.length !== 8 || entry.parts[5] !== '/game' ||
      file.length !== entry.length || hash(file) !== entry.sha ||
      !Buffer.isBuffer(html) || html.length > maxBytes ||
      entry.lengths.reduce((a, b) => a + b, html.length) > maxBytes) throw Error('Invalid picker input');
  verifyPicker(path, html, deployment);
  const pack = Buffer.concat([file, gzipSync(html, { level: 9 })]);
  if (pack.length > maxBytes) throw Error('Picker exceeds pack budget');
  return {
    pack,
    entry: {
      ...entry,
      lengths: [...entry.lengths, html.length],
      sha: hash(pack),
      length: pack.length,
      parts: [...entry.parts, 'picker'],
      offsets: [...entry.offsets, pack.length],
    },
  };
}

function verifyPicker(path, html, deployment) {
  const slug = path.slice(6);
  const text = html.toString('utf8');
  if (!/^vgcat-[a-f0-9]{32}$/.test(deployment) || !text.includes('data-dpl-id="' + deployment + '"') ||
      !text.includes('rel="canonical" href="https://www.verdict.games/compare"') ||
      !text.includes('href="' + path + '"') ||
      !text.includes('aria-label="Remove first game"') ||
      text.includes('aria-label="Remove second game"') ||
      !text.includes(String.raw`{\"g1\":\"${slug}\",\"g2\":\"\",`)) {
    throw Error('Picker selection mismatch');
  }
}
