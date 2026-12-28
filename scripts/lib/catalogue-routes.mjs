import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maxBytes = 2 * 1024 * 1024;

// The Worker only needs this decoder. It never scans other routes on a request.
export function decodeCatalogueRoute(row, parts) {
  const [sha, type, ...sizes] = JSON.parse(row);
  const lengths = sizes.slice(8);
  const offsets = [0];
  for (let i = 0; i < 8; i++) offsets.push(offsets[i] + sizes[i]);
  return { encoding: 'gzip', lengths, sha, length: offsets[8], parts: parts[type], offsets };
}

// Call only with an independently verified, visibility-approved inventory.
// Reconstruct the full generation before uploading the smaller lookup.
export function compileCatalogueRoutes({ index, assets, revision, capturedAt, generation, withdrawn }) {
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
    if (entry.encoding !== 'gzip' || JSON.stringify(entry.parts) !== JSON.stringify(expected) ||
        !Array.isArray(entry.offsets) || entry.offsets.length !== 9 || entry.offsets[0] !== 0 ||
        entry.offsets.at(-1) !== entry.length || !Array.isArray(entry.lengths) || entry.lengths.length !== 8 ||
        !entry.lengths.every(n => Number.isSafeInteger(n) && n > 0) ||
        entry.lengths.reduce((a, b) => a + b, 0) > maxBytes) throw Error('Unexpected catalogue segments');
    const key = '/' + entry.sha + '.bin';
    const file = assets.get(key);
    if (!Buffer.isBuffer(file) || file.length !== entry.length || file.length > maxBytes ||
        referenced.has(key) || hash(file) !== entry.sha) throw Error('Unverified catalogue file');
    referenced.add(key);
    const sizes = [];
    for (let i = 0; i < 8; i++) {
      const start = entry.offsets[i], end = entry.offsets[i + 1];
      if (!Number.isSafeInteger(end) || end <= start || end > file.length) throw Error('Invalid catalogue offsets');
      const body = gunzipSync(file.subarray(start, end), { maxOutputLength: entry.lengths[i] });
      if (body.length !== entry.lengths[i]) throw Error('Invalid catalogue body');
      sizes.push(end - start);
    }
    let type = parts.findIndex(p => p[5] === prefix);
    if (type === -1) type = parts.push(expected) - 1;
    table[path] = JSON.stringify([entry.sha, type, ...sizes, ...entry.lengths]);
  }
  const reconstructed = Object.fromEntries(paths.map(path => [path, decodeCatalogueRoute(table[path], parts)]));
  if (hash(JSON.stringify([revision, capturedAt, reconstructed])) !== generation ||
      JSON.stringify(index) !== JSON.stringify(reconstructed)) throw Error('Catalogue generation mismatch');
  return { table, parts };
}
