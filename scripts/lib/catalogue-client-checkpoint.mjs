import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { clientEntries } from './catalogue-static.mjs';

// Never carry page bytes, old route lists, or a new validity deadline.
// Only use in a clean runner after authenticated checkpoint decryption.
// The normal staging checks still apply to both graphs together.
function transfer(manifest, checked, load, save) {
  let size = 0;
  return clientEntries(manifest, checked.client).map(([path, expected], i) => {
    const bytes = load(path, i);
    size += bytes.length;
    if (!bytes.length || bytes.length > 2097152 || size > 8 * 1024 ** 2 ||
        createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('Prior asset drift');
    return save(bytes, path);
  });
}

export function archiveClient({ release, checked, root, manifest }) {
  const files = transfer(manifest, checked, path => readFileSync(join(root, path)), b => b.toString('base64'));
  return { release, checked, manifest: manifest.toString('base64'), files };
}

export function restoreClient({ release, checked, files, manifest: encoded }, root) {
  const manifest = Buffer.from(encoded, 'base64');
  if (!Array.isArray(files) || clientEntries(manifest, checked.client).length !== files.length)
    throw Error('Incomplete prior client');
  mkdirSync(root);
  transfer(manifest, checked, (_, i) => Buffer.from(files[i], 'base64'), (bytes, path) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: 'wx' });
  });
  return { release, checked, manifest, root };
}
