import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

createRequire(import.meta.url)('next/dist/server/node-environment');
const { decodePublic, encodePublic, compactPublicCache } = await import('./compact-public-cache');

// Run the installed Next implementation outside an App render. Here it
// awaits writes directly, so a failed write can reject after a good query.
function backend() {
  return {
    generateSimpleCacheKey: vi.fn(async (key: string) => key),
    get: vi.fn<() => Promise<unknown>>().mockResolvedValue(null),
    set: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
}
let cache: ReturnType<typeof backend>;
beforeEach(() => {
  cache = backend();
  vi.stubGlobal('__incrementalCache', cache);
});
afterEach(() => vi.unstubAllGlobals());

it('preserves ordinary JSON values, including empty and null results',()=>{
  for (const value of [null,false,[],0,'', {gzip:'not an envelope'}]) {
    expect(decodePublic(encodePublic(value))).toEqual(value);
  }
});

it('bounds expansion, rejects damaged data and round-trips Unicode',()=>{
  const value=Array.from({length:400},(_,i)=>({id:i,title:'Café — 旅',genres:['Action','RPG']}));
  const stored=encodePublic(value);
  expect(stored).toHaveProperty('gzip');
  expect(decodePublic(stored)).toEqual(value);
  expect(JSON.stringify(stored).length).toBeLessThan(8192);
  expect(()=>decodePublic({gzip:'not-valid'})).toThrow();
  expect(()=>encodePublic('a'.repeat(2*1024*1024))).toThrow();
});

it('delivers oversized public reads once without caching and propagates source failures',async()=>{
  const value = 'x'.repeat(2*1024*1024);
  const read = vi.fn().mockResolvedValueOnce(value).mockRejectedValueOnce(new Error('source'));
  const cached = compactPublicCache(read,['oversize-test'],{revalidate:300});
  expect(await cached()).toBe(value);
  await expect(cached()).rejects.toThrow('source');
  expect(read).toHaveBeenCalledTimes(2);
  expect(cache.set).not.toHaveBeenCalled();
});

it('returns the resolved source once on write rejection and keeps tags and the existing key', async () => {
  cache.set.mockRejectedValue(new Error('cache write unavailable'));
  const read = vi.fn(async (slug: string): Promise<string | null> => slug);
  const get = compactPublicCache(read, ['games-v1'], { revalidate: 300, tags: ['games'] });
  expect(await get('demo')).toBe('demo');
  expect(read).toHaveBeenCalledTimes(1);
  expect(cache.generateSimpleCacheKey).toHaveBeenCalledWith(
    'function () { [native code] }-games-v1,public-json-gz1-["demo"]');
  expect(cache.set).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ revalidate: 300 }),
    expect.objectContaining({ tags: ['games'] }));
  read.mockResolvedValueOnce(null);
  expect(await get('demo')).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it('shares a pending fallback across identical reads and forgets failed and successful requests', async () => {
  cache.get.mockRejectedValue(new Error('cache unavailable'));
  const failure = new Error('source unavailable');
  const read = vi.fn(async (id: number) => id).mockRejectedValueOnce(failure);
  const get = compactPublicCache(read, ['cards-v1'], { revalidate: 300 });
  const failures = await Promise.allSettled([get(1), get(1)]);
  expect(failures).toEqual(Array(2).fill({ status: 'rejected', reason: failure }));
  expect(read).toHaveBeenCalledTimes(1);
  expect(await Promise.all([get(1), get(1), get(2)])).toEqual([1, 1, 2]);
  expect(read).toHaveBeenCalledTimes(3);
  await get(1);
  expect(read).toHaveBeenCalledTimes(4);
  expect(cache.set).not.toHaveBeenCalled();
});

it('coalesces cold source work within one namespace without skipping independent render cache checks', async () => {
  const a = vi.fn(async (id: number) => id);
  const b = vi.fn(async (id: number) => -id);
  const get = compactPublicCache(a, ['v1'], { revalidate: 60 });
  const other = compactPublicCache(b, ['v2'], { revalidate: 60 });
  expect(await Promise.all([get(8), get(8), other(8)])).toEqual([8, 8, -8]);
  expect(a).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledTimes(1);
  expect(cache.get).toHaveBeenCalledTimes(3);
});

it('uses a healthy hit and falls back on damaged JSON or a corrupt gzip envelope', async () => {
  const hit = (body: string) => ({ value: { kind: 'FETCH', data: { body } } });
  cache.get.mockResolvedValueOnce(hit('{"json":false}')).mockResolvedValueOnce(hit('{'))
    .mockResolvedValueOnce(hit('{"gzip":"broken"}')).mockResolvedValueOnce(hit('{"json":null,"extra":1}'));
  const read = vi.fn(async () => true);
  const get = compactPublicCache(read, ['recovery'], { revalidate: 120 });
  expect(await get()).toBe(false);
  for (let i = 0; i < 3; i++) expect(await get()).toBe(true);
  expect(read).toHaveBeenCalledTimes(3);
  expect(cache.set).not.toHaveBeenCalled();
});

it('never starts a source read after cancellation or Next control flow', async () => {
  const read = vi.fn(async () => 'unexpected');
  const get = compactPublicCache(read, ['deadlines'], { revalidate: 60 });
  for (const error of [new DOMException('cancelled', 'AbortError'),
    new DOMException('expired', 'TimeoutError'), Object.assign(new Error(), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' })]) {
    cache.get.mockRejectedValueOnce(error);
    await expect(get()).rejects.toBe(error);
  }
  expect(read).not.toHaveBeenCalled();
});

it('keeps an App render usable when Next schedules a deferred persistence failure', async () => {
  const { workAsyncStorage } = createRequire(import.meta.url)('next/dist/server/app-render/work-async-storage.external');
  const error = new Error('write rejected');
  cache.set.mockRejectedValue(error);
  const read = vi.fn(async () => ({ title: 'Public fixture' }));
  const get = compactPublicCache(read, ['app-render'], { revalidate: 60 });
  const store = { route: '/public', incrementalCache: cache, pendingRevalidates: {} };
  const result = await workAsyncStorage.run(store, get);
  // App Router owns these promises after the render. Observe them here as
  // the framework would, without patching its request store in the helper.
  const writes = await Promise.allSettled(Object.values(store.pendingRevalidates));
  expect(writes).toEqual([{ status: 'rejected', reason: error }]);
  expect(result).toEqual({ title: 'Public fixture' });
  expect(read).toHaveBeenCalledTimes(1);
});

it('bounds pending keys and releases them after a burst', async () => {
  const read = vi.fn(async (key: string) => key);
  const get = compactPublicCache(read, ['bounded'], { revalidate: 300 });
  const keys = Array.from({ length: 33 }, (_, index) => String(index));
  const burst = [...keys, '0', '32'];
  expect(await Promise.all(burst.map(key => get(key)))).toEqual(burst);
  expect(read).toHaveBeenCalledTimes(34);
  await Promise.all([get('32'), get('32')]);
  expect(read).toHaveBeenCalledTimes(35);
  await Promise.all([get('x'.repeat(17_000)), get('x'.repeat(17_000))]);
  expect(read).toHaveBeenCalledTimes(37);
});

it('shares a cold public API fill across separate request stores, including the persistence write', async () => {
  const { workAsyncStorage } = createRequire(import.meta.url)('next/dist/server/app-render/work-async-storage.external');
  const { createBudgetedPublicRead, boundedHomepageRead } = await import('./homepage-budget');
  const read = vi.fn(async (key: string) => ({ slug: key }));
  const get = compactPublicCache(read, ['api-related-test'], { revalidate: 300 },
    createBudgetedPublicRead<{slug: string}>(32));
  const stores = Array.from({ length: 12 }, () => ({
    route: '/api/games/[slug]/related', incrementalCache: cache, pendingRevalidates: {},
  }));
  const results = await Promise.all(stores.map(store =>
    workAsyncStorage.run(store, () => boundedHomepageRead(3500, () => get('portal-2')))));
  await Promise.all(stores.flatMap(store => Object.values(store.pendingRevalidates)));
  expect(results).toEqual(stores.map(() => ({ slug: 'portal-2' })));
  expect(read).toHaveBeenCalledTimes(1);
  expect(cache.set).toHaveBeenCalledTimes(1);
  expect(cache.get).toHaveBeenCalledTimes(1);
});

it('rejects whole-lookup sharing when render tags must be attached independently', async () => {
  const { createBudgetedPublicRead } = await import('./homepage-budget');
  expect(() => compactPublicCache(async () => 'public', ['tagged'], { revalidate: 60, tags: ['home'] },
    createBudgetedPublicRead<string>())).toThrow('Cannot share tagged');
});

it('never renews a stale ISR result after a failed foreground refresh', async () => {
  const require = createRequire(import.meta.url);
  const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external');
  const { workUnitAsyncStorage } = require('next/dist/server/app-render/work-unit-async-storage.external');
  const read = vi.fn(async () => 'new').mockRejectedValueOnce(new Error('hub unavailable'));
  const load = compactPublicCache(read, ['hub'], { revalidate: 21600, awaitSourceRefresh: true });
  const render = () => workAsyncStorage.run(
    { route: '/developers/test', incrementalCache: cache, pendingRevalidates: {} },
    () => workUnitAsyncStorage.run({ type: 'prerender-legacy', revalidate: Infinity, tags: [] }, load),
  );
  const value = { kind: 'FETCH', data: { body: '{"json":"old"}' } };
  cache.get.mockResolvedValue({ value, isStale: true });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(render()).rejects.toThrow('hub unavailable');
    expect(cache.set).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    await expect(render()).resolves.toBe('new');
    expect(cache.set).toHaveBeenCalledTimes(1);
    cache.get.mockResolvedValue({ value, isStale: false });
    await expect(render()).resolves.toBe('old');
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    logged.mockRestore();
  }
});

it('preserves the API stale response while a failed background refresh settles', async () => {
  const { workAsyncStorage } = createRequire(import.meta.url)('next/dist/server/app-render/work-async-storage.external');
  const read = vi.fn(async () => { throw new Error('directory unavailable'); });
  const load = compactPublicCache(read, ['directory'], { revalidate: 21600 });
  const store = { route: '/api/developers/test', incrementalCache: cache, pendingRevalidates: {} };
  cache.get.mockResolvedValue({
    value: { kind: 'FETCH', data: { body: '{"json":"previous"}' } }, isStale: true,
  });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(workAsyncStorage.run(store, load)).resolves.toBe('previous');
    await Promise.all(Object.values(store.pendingRevalidates));
    expect(cache.set).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});

it('encodes one compressed payload per cold read while keeping independent Next lookups', async () => {
  const payload = 'archive'.repeat(5000);
  const serialize = vi.fn(() => ({ payload }));
  const read = vi.fn(async () => ({ toJSON: serialize }));
  const get = compactPublicCache(read, ['public-burst'], { revalidate: 60 });
  const results = await Promise.all(Array.from({length:12}, () => get()));
  expect(results).toEqual(Array(12).fill({payload}));
  expect(cache.get).toHaveBeenCalledTimes(12);
  expect(read).toHaveBeenCalledTimes(1);
  expect(serialize).toHaveBeenCalledTimes(1);
  await get();
  expect(serialize).toHaveBeenCalledTimes(2);
});
