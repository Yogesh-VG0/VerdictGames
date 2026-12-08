import { afterEach, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ getServerSupabase: () => ({ from: () => {
  const query = { select: () => query, eq: () => query, abortSignal: () => query,
    maybeSingle: store.read, upsert: () => ({ abortSignal: store.write }) };
  return query;
} }) }));

import { gxFetchWithCache } from './gx-cache';

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it('shares a single cold provider refresh and write for concurrent identical callers', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  store.read.mockResolvedValue({ data: null });
  store.write.mockResolvedValue({ error: null });
  const fetcher = vi.fn(async () => [{ id: 1 }]);
  const fetch = () => gxFetchWithCache('news_feed', fetcher);
  const [first, second] = await Promise.all([fetch(), fetch()]);
  expect(second).toEqual(first);
  expect(first.source).toBe('live');
  expect(store.read).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(store.write).toHaveBeenCalledTimes(1);
  await fetch();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('keeps separate provider acceptance contracts and serves valid last-known-good on failure', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  store.read.mockResolvedValue({ data: { payload: [{ id: 1 }], fetched_at: new Date(Date.now() - 1500).toISOString() } });
  const fetcher = vi.fn(async () => { throw new Error('Provider unavailable'); });
  const [accept, reject] = await Promise.all([
    gxFetchWithCache('news_feed', fetcher, 1000, () => true),
    gxFetchWithCache('news_feed', fetcher, 1000, () => false),
  ]);
  expect(accept).toEqual({ data: [{ id: 1 }], source: 'cache', fetchedAt: expect.any(String) });
  expect(reject).toEqual({ data: [], source: 'empty' });
  expect(store.write).not.toHaveBeenCalled();
});
