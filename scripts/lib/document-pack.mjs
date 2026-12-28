// Offline build input only. The independent inventory must come from the
// admitted public generation. A matching digest alone cannot prove visibility.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const limit = 256 * 1024;

export function packDocuments({ records, inventory, columns, revision }) {
  if (
    !/^[a-f0-9]{64}$/.test(revision) ||
    typeof revision !== 'string' ||
    !inventory.length ||
    inventory.length !== records.length ||
    !columns.includes('slug') ||
    !columns.includes('id') ||
    new Set(columns).size !== columns.length
  )
    throw Error('Invalid snapshot contract');
  const rows = new Map(records.map((row) => [row.slug, row]));
  const ids = new Set();
  const parts = [],
    index = [];
  let offset = 0;
  for (const { slug, id } of inventory) {
    const row = rows.get(slug);
    if (
      typeof slug !== 'string' ||
      !/^[a-z0-9-]+$/.test(slug) ||
      typeof id !== 'string' ||
      !id ||
      !row ||
      row.id !== id ||
      ids.has(id)
    ) {
      throw Error('Snapshot membership mismatch');
    }
    ids.add(id);
    rows.delete(slug);
    if (
      Object.keys(row).length !== columns.length ||
      columns.some((k) => !Object.hasOwn(row, k) || row[k] === undefined)
    )
      throw Error('Projection mismatch');
    const bytes = Buffer.from(JSON.stringify(Object.fromEntries(columns.map((k) => [k, row[k]]))));
    if (bytes.length > limit) throw Error('Oversized document input');
    index.push([slug, id, offset, bytes.length, digest(bytes)]);
    parts.push(bytes);
    offset += bytes.length;
  }
  const manifest = Buffer.from(JSON.stringify({ revision, index }));
  return { data: Buffer.concat(parts), manifest, fingerprint: digest(manifest) };
}

// Read only the selected byte range per route. Offsets are bytes, not UTF-16
// positions. Never fall back to a live read on corruption or a missing identity.
export async function openDocuments(path, manifest, { revision, fingerprint }) {
  if (digest(manifest) !== fingerprint) throw Error('Snapshot manifest changed');
  const meta = JSON.parse(manifest.toString('utf8'));
  if (meta.revision !== revision) throw Error('Visibility revision changed');
  const lookup = new Map(meta.index.map(([slug, ...entry]) => [slug, entry]));
  if (
    !lookup.size ||
    lookup.size > 10000 ||
    lookup.size !== meta.index.length ||
    [...lookup.keys()].some((slug) => typeof slug !== 'string' || !/^[a-z0-9-]{1,100}$/.test(slug))
  ) {
    throw Error('Invalid build inventory');
  }
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    const last = meta.index.at(-1);
    if (!stat.isFile() || stat.size !== last[2] + last[3]) throw Error('Incorrect snapshot size');
    return {
      slugs: Object.freeze([...lookup.keys()]),
      close: () => handle.close(),
      async read(slug) {
        if (!lookup.has(slug)) throw Error('Unknown document');
        const [id, position, size, hash] = lookup.get(slug);
        if (!Number.isSafeInteger(size) || size < 1 || size > limit) throw Error('Invalid size');
        const bytes = Buffer.alloc(size);
        const result = await handle.read(bytes, 0, size, position);
        if (result.bytesRead !== size || digest(bytes) !== hash) throw Error('Snapshot record changed');
        const row = JSON.parse(bytes.toString('utf8'));
        if (row.slug !== slug || row.id !== id) throw Error('Snapshot identity changed');
        return row;
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
