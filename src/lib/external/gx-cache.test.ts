import { afterEach, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ getServerSupabase: () => ({ from: () => {
  const query = { select: () => query, eq: () => query, abortSignal: () => query,
    maybeSingle: store.read, upsert: () => ({ abortSignal: store.write }) };
  return query;
} }) }));

import { gxFetchCalendarMonthSnapshot, gxFetchWithCache, readGXDealsSnapshot, savedGXFeed } from './gx-cache';

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it('preserves a retained month and its original timestamp when the feed does not cover it', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  const month = `${new Date().getUTCFullYear() + 1}-06`;
  const fetchedAt = '2026-04-03T17:00:00.000Z';
  const game = { title: 'Fixture release', releaseDate: `${month}-19` };
  store.read.mockResolvedValueOnce({ data: { payload: [game], fetched_at: fetchedAt, snapshot_version: 2 } });
  store.read.mockResolvedValueOnce({ data: null });

  await expect(gxFetchCalendarMonthSnapshot(month, async () => [])).resolves.toMatchObject({
    source: 'snapshot', fetchedAt, items: [game],
  });
  await expect(gxFetchCalendarMonthSnapshot(month, async () => [])).resolves.toEqual({
    month, source: 'empty', items: [], feedAvailable: true,
  });
  expect(store.write).not.toHaveBeenCalled();
});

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

it('renders only fresh saved feed data and never refreshes stale or absent rows from a page', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture');
  const network = vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('Unexpected upstream'));
  try {
    for (const key of ['deals','top_games'] as const) {
      store.read.mockResolvedValueOnce({data:{payload:[{id:'1'}],fetched_at:new Date().toISOString()}});
      await expect(savedGXFeed(key,60000,Array.isArray)).resolves.toEqual([{id:'1'}]);
      for (const data of [null,{payload:[{id:'2'}],fetched_at:new Date(Date.now()-90000).toISOString()}]) {
        store.read.mockResolvedValueOnce({data});
        await expect(savedGXFeed(key,60000,Array.isArray)).rejects.toThrow('Saved feed expired');
      }
    }
    expect(store.write).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  } finally { network.mockRestore(); }
});

it('reuses the saved month without an upstream call or write, while maintenance can still refresh', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  const month = '2099-12';
  const fetchedAt = new Date(Date.now() - 45 * 60_000).toISOString();
  const game = { title: 'Fixture release', releaseDate: month + '-19' };
  store.read.mockResolvedValue({ data: { payload: [game], fetched_at: fetchedAt, snapshot_version: 2 } });
  const provider = vi.fn(async () => []);
  await expect(gxFetchCalendarMonthSnapshot(month, provider)).resolves.toMatchObject({
    source: 'snapshot', fetchedAt, items: [game],
  });
  expect(provider).not.toHaveBeenCalled();
  expect(store.write).not.toHaveBeenCalled();
  await gxFetchCalendarMonthSnapshot(month, provider, true);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('does not turn future or wrong-month observations into trusted calendar results', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  for (const [date, time] of [['2099-11-01', Date.now()], ['2099-12-01', Date.now()+60000]] as const) {
    store.read.mockResolvedValueOnce({data:{payload:[{title:'Fixture',releaseDate:date}],
      fetched_at:new Date(time).toISOString(),snapshot_version:2}});
    await expect(gxFetchCalendarMonthSnapshot('2099-12',async()=>[])).resolves.toMatchObject({source:'empty'});
  }
});

it('retains observation time on saved Home deals and refuses missing, expired or future snapshots', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  const payload = [{ id: 'sale' }];
  const fetchedAt = new Date(Date.now() - 90 * 60_000).toISOString();
  store.read.mockResolvedValueOnce({data:{payload, fetched_at:fetchedAt}});
  await expect(readGXDealsSnapshot()).resolves.toEqual({rows:payload,fetchedAt});
  for (const at of ['', new Date(Date.now()+60000).toISOString(),new Date(Date.now()-7200000).toISOString()]) {
    store.read.mockResolvedValueOnce({data:{payload,fetched_at:at}});
    await expect(readGXDealsSnapshot()).rejects.toThrow('expired');
  }
  expect(store.write).not.toHaveBeenCalled();
});
