import { gzipSync, gunzipSync } from 'node:zlib';
import { unstable_cache } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';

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
  // Compress ordinary card batches more tightly. Keep multi-megabyte
  // catalogue work on the fastest setting to bound synchronous CPU time.
  const gzip = gzipSync(json, { level: bytes <= 256 * 1024 ? 6 : 1 }).toString('base64');
  return gzip.length + 11 < bytes ? { gzip } : { json: value };
}

export function decodePublic<T>(entry: Stored<T>): T {
  if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 1)
    throw Error('Invalid public cache envelope');
  if ('json' in entry && entry.json !== undefined) return entry.json;
  if (!('gzip' in entry) || typeof entry.gzip !== 'string' || entry.gzip.length > ceiling)
    throw Error('Invalid compressed public cache value');
  return JSON.parse(gunzipSync(Buffer.from(entry.gzip,'base64'), {
    maxOutputLength: ceiling,
  }).toString('utf8')) as T;
}

export function compactPublicCache<Args extends unknown[], T>(
  read: (...args: Args) => Promise<T>, keys: string[],
  { awaitSourceRefresh, ...options }: { revalidate: number; tags?: string[]; awaitSourceRefresh?: boolean },
  sharePublicApiRead?: (key: string, read: () => Promise<T>) => Promise<T>,
) {
  // Every render must still visit Next for its own tags and freshness.
  // Only opt in for a public API whose result has no request-specific data
  // or per-render tags. Each cache namespace needs its own coalescer.
  if (sharePublicApiRead && options.tags?.length) throw Error('Cannot share tagged API cache reads');
  // Share only concurrent source work within this public namespace. Never
  // retain a settled result, including a cached miss or a withdrawn record.
  const pending = new Map<string, Promise<T>>();
  // Each render must still perform its own cache lookup and register its
  // tags. Only share serialization for callers of the same in-flight read.
  // A later miss gets a new promise, even for identical arguments.
  const encoded = new WeakMap<Promise<T>, Promise<Stored<T>>>();
  const source = (args: Args) => {
    if (sharePublicApiRead) return Promise.resolve().then(() => read(...args));
    const key = JSON.stringify(args);
    const active = pending.get(key);
    if (active) return active;
    if (pending.size >= 32 || key.length > 16_384) return Promise.resolve().then(() => read(...args));
    const work = Promise.resolve().then(() => read(...args)).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  };
  const lookup = async (...args: Args): Promise<T> => {
    // A rejected write may arrive after the query has already settled.
    // Remember that promise only for this invocation, including rejections.
    let attempt: Promise<T> | undefined;
    const fill = async (...params: Args) => {
      attempt ??= source(params);
      const existing = encoded.get(attempt);
      if (existing) return existing;
      const entry = attempt.then(value => encodePublic(value));
      encoded.set(attempt, entry);
      return entry;
    };
    // Keep the existing bound source, explicit keys and argument vector.
    // Next includes all three in its cross-deployment cache key.
    const cached = unstable_cache(fill.bind(null), [...keys,'public-json-gz1'], options);
    try {
      const entry = await cached(...args);
      // Next can resolve a failed foreground refresh with its old envelope.
      // An ISR render must not renew that old result for another full interval.
      // Follow only the source promise already started by this lookup.
      if (awaitSourceRefresh && attempt) return attempt;
      return decodePublic<T>(entry);
    } catch (error) {
      unstable_rethrow(error);
      if (attempt) return attempt;
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error;
      // A failed lookup or corrupt stored envelope never started a source
      // read. Fall back to the same guarded read, with no persistence retry.
      return source(args);
    }
  };
  if (!sharePublicApiRead) return lookup;
  return (...args: Args): Promise<T> => {
    const key = JSON.stringify(args);
    return key.length > 16_384 ? lookup(...args) : sharePublicApiRead(key, () => lookup(...args));
  };
}
