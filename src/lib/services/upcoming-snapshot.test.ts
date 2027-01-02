import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ reads: 0, stored: null as unknown, live: vi.fn() }));
vi.mock('@/lib/external/rawg', () => ({ getRawgUpcoming: state.live }));
vi.mock('next/cache', () => ({ unstable_cache: (read: unknown) => read }));
vi.mock('@/lib/supabase/server', () => ({ getServerSupabase: () => ({ from: () => {
  const query: Record<string, unknown> = {};
  for (const method of ['select','in']) query[method] = () => query;
  query.abortSignal = async () => { state.reads++; return { data: state.stored ? [{feed_key:'discovery:rawg:upcoming:v1', ...state.stored}] : [], error: null }; };
  return query;
} }) }));
import { readPublishedOnly, readCalendarUpcomingSnapshot, readUpcomingSnapshot } from './upcoming-snapshot';
const results = [{ id: 391403, name:'Path of Exile 2', slug:'path-of-exile-2', tba:false, released:'2026-12-11', added:537, ratings_count:67, rating:3.55, genres:[],tags:[],platforms:[] }];
describe('durable upcoming snapshot', () => {
  beforeEach(() => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','synthetic-only'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','http://127.0.0.1');
    state.reads = 0; state.stored = null; state.live.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());
  it('shares concurrent snapshot misses and retains no settled source copy', async () => {
    state.stored = { payload: { results, complete: true, count: 1 }, fetched_at: new Date().toISOString() };
    await Promise.all([readPublishedOnly(), readCalendarUpcomingSnapshot(), readUpcomingSnapshot()]);
    expect(state.reads).toBe(1);
    state.stored = null;
    await expect(readPublishedOnly()).rejects.toThrow();
    expect(state.reads).toBe(2);
    expect(state.live).not.toHaveBeenCalled();
  });
  it('does not retry the same failed Calendar read before provider recovery', async () => {
    state.live.mockResolvedValue({ results, count: 1 });
    expect((await readCalendarUpcomingSnapshot()).results).toEqual(results);
    expect(state.reads).toBe(1);
    expect(state.live).toHaveBeenCalledTimes(1);
  });
  it('keeps Home on complete scheduled snapshots without live fallback', async () => {
    await expect(readPublishedOnly()).rejects.toThrow();
    for (const hours of [-1, 9, 13]) {
      const fetched_at = new Date(Date.now() - hours * 3600000).toISOString();
      state.stored = { payload: {results, complete:true, count:results.length}, fetched_at };
      if (hours === 9) expect((await readPublishedOnly()).fetchedAt).toBe(fetched_at);
      else await expect(readPublishedOnly()).rejects.toThrow();
    }
    expect(state.live).not.toHaveBeenCalled();
  });
  it('serves a fresh snapshot without contacting RAWG', async () => {
    state.stored = { payload: { results, complete: true, count:results.length }, fetched_at: new Date().toISOString() };
    expect((await readUpcomingSnapshot()).results).toEqual(results);
    expect(state.live).not.toHaveBeenCalled();
  });
  it('preserves original freshness during indefinite downtime', async () => {
    state.stored = { payload: { results, complete: true, count: results.length }, fetched_at:'2020-01-01T00:00:00Z' };
    state.live.mockRejectedValue(new Error('timeout'));
    expect(await readUpcomingSnapshot()).toEqual({ results, fetchedAt:'2020-01-01T00:00:00Z', complete:true });
  });
  it('uses a still-valid published calendar snapshot during the live refresh interval', async () => {
    const fetched_at = new Date(Date.now() - 9 * 60 * 60 * 1000).toISOString();
    state.stored = { payload: { results, complete: true, count: results.length }, fetched_at };
    expect(await readCalendarUpcomingSnapshot()).toMatchObject({ fetchedAt: fetched_at, complete: true, results });
    expect(state.live).not.toHaveBeenCalled();
  });
  it('does not replace a successful snapshot with an empty or malformed response', async () => {
    state.stored = { payload: { results, complete: true, count: results.length }, fetched_at:'2020-01-01T00:00:00Z' };
    state.live.mockResolvedValue({ results: [] });
    expect((await readUpcomingSnapshot()).results).toEqual(results);
    state.live.mockResolvedValue({ results: [{ name:'wrong shape' }] });
    expect((await readUpcomingSnapshot()).results).toEqual(results);
  });
  it('uses fresh provider data on recovery and rejects an invalid cold read', async () => {
    state.live.mockResolvedValue({ results, count: results.length });
    expect((await readUpcomingSnapshot()).results).toEqual(results);
    state.live.mockResolvedValue({ results: [] });
    await expect(readUpcomingSnapshot()).rejects.toThrow('Invalid');
  });
});
it('serves the last valid upcoming feed without live calls and rejects expiry',async()=>{
 vi.stubEnv('NODE_ENV','production');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture');vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','http://127.0.0.1');
 try{
  state.live.mockClear();
  state.stored={payload:{results,complete:true,count:1},fetched_at:new Date(Date.now()-9*3600000).toISOString()};
  expect((await readUpcomingSnapshot()).results).toHaveLength(1);
  state.stored=null;
  await expect(readUpcomingSnapshot()).rejects.toThrow();
  expect(state.live).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();}
});
