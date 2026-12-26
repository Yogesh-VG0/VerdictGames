import { gzipSync, gunzipSync } from 'node:zlib';
import { unstable_cache } from 'next/cache';

// Only JSON public reads with explicit, globally unique versioned namespaces.
// The cache stores either ordinary JSON or one compressed envelope. There is
// no process-wide stale copy, and source failures never become cache entries.
const unit = 8192;
const ceiling = 2 * 1024 * 1024;
type Stored<T> = { json: T } | { gzip: string };

export function encodePublic<T>(value: T, onOversize?: () => never): Stored<T> {
  const json = JSON.stringify(value);
  const bytes = Buffer.byteLength(json);
  if (bytes > ceiling) {
    onOversize?.();
    throw Error('Public cache input exceeds size limit');
  }
  if (bytes + 9 <= unit) return { json: value };
  const gzip = gzipSync(json, { level: 1 }).toString('base64');
  return gzip.length + 11 < bytes ? { gzip } : { json: value };
}

export function decodePublic<T>(entry: Stored<T>): T {
  if ('json' in entry) return entry.json;
  return JSON.parse(gunzipSync(Buffer.from(entry.gzip,'base64'), {
    maxOutputLength: ceiling,
  }).toString('utf8')) as T;
}

export function compactPublicCache<Args extends unknown[], T>(
  read: (...args: Args) => Promise<T>, keys: string[],
  options: { revalidate: number; tags?: string[] },
) {
  // Skip persistence for oversized results without a second source request.
  // Keep the bypass local to this wrapper so genuine errors still propagate.
  class Oversize extends Error {
    constructor(readonly value: T) { super('Oversized public response'); }
  }
  const fill = async (...args: Args) => {
    const value = await read(...args);
    return encodePublic(value, () => { throw new Oversize(value); });
  };
  // Bound source prevents per-bundle minification from splitting the same
  // namespace between RSC and API callers. Never share with old raw entries.
  const cached = unstable_cache(fill.bind(null), [...keys,'public-json-gz1'], options);
  return async (...args: Args): Promise<T> => {
    try {
      return decodePublic<T>(await cached(...args));
    } catch (error) {
      if (error instanceof Oversize) return error.value;
      throw error;
    }
  };
}
