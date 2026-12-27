import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ configured: vi.fn(), upcoming: vi.fn(), gx: vi.fn(), catalogue: vi.fn(), cacheKeys: vi.fn() }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown, keys: string[]) => { state.cacheKeys(keys); return fn; } }));
vi.mock('@/lib/services/explore', () => ({ loadExplore: state.upcoming }));
vi.mock('@/lib/external/gx-cache', () => ({ gxFetchCalendarMonthSnapshot: state.gx }));
vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: state.configured,
  getPublicSupabase: () => ({ from: state.catalogue }),
}));
vi.mock('@/lib/catalogue-withdrawal-fallback', () => ({
  withdrawnCatalogueFallback: (path: string) => path === '/game/removed' ? {} : null,
}));
const preview = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/preview-edge-gx', () => ({ previewEdgeGX: preview }));
import { loadCalendarMonth } from './calendar';

describe('calendar snapshot fallback', () => {
  const month = '2099-12';
  const item = (name: string, precision: string, value: string) => ({
    rawgId: name.length, name, slug: name.toLowerCase().replaceAll(' ', '-'),
    released: '2099-12-31', releaseTiming: { precision, value }, image: 'https://example.com/poster.jpg',
    genres: [], platforms: [],
  });
  afterEach(() => vi.unstubAllEnvs());

  it('applies the final withdrawal check and limit to edge preview data too', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERDICT_PREVIEW_EDGE_GX', '1');
    const items = [{slug:'removed'}, {slug:'visible'}, {slug:'another'}];
    preview.mockResolvedValueOnce(Response.json({success:true,data:{month,items}}));
    expect((await loadCalendarMonth(month, 1)).items).toEqual([{slug:'visible'}]);
  });

  beforeEach(() => {
    state.configured.mockReturnValue(true);
    state.upcoming.mockReset();
    const query: Record<string, unknown> = {};
    for (const method of ['select', 'not', 'neq', 'or', 'gte', 'lte', 'order', 'limit']) query[method] = () => query;
    query.abortSignal = () => Promise.resolve({ data: [], error: null });
    state.catalogue.mockReturnValue(query);
    state.gx.mockResolvedValue({ items: [], source: 'snapshot', fetchedAt: new Date().toISOString() });
  });

  it('never caches missing configuration as an empty release month and retries on recovery', async () => {
    state.configured.mockReturnValueOnce(false);
    state.cacheKeys.mockClear();
    expect(await loadCalendarMonth(month)).toMatchObject({ unavailable: true, items: [] });
    expect(state.cacheKeys).not.toHaveBeenCalled();
    state.upcoming.mockResolvedValue({ items: [], source: 'rawg' });
    await loadCalendarMonth(month);
    expect(state.cacheKeys).toHaveBeenCalledTimes(1);
  });

  it('shares a simultaneous cold month without retaining partial results', async () => {
    state.upcoming.mockResolvedValue(null);
    state.gx.mockClear();
    const [a,b] = await Promise.all([loadCalendarMonth(month), loadCalendarMonth(month)]);
    expect(a).toEqual(b);
    expect(state.gx).toHaveBeenCalledTimes(1);
    await loadCalendarMonth(month);
    expect(state.gx).toHaveBeenCalledTimes(2);
  });

  it('separates warm month snapshots across a UTC date boundary', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    try {
      state.upcoming.mockResolvedValue({ source: 'rawg', items: [] });
      vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
      await loadCalendarMonth('2027-01');
      const before = state.cacheKeys.mock.lastCall?.[0];
      await loadCalendarMonth('2027-01');
      expect(state.cacheKeys.mock.lastCall?.[0]).toEqual(before);
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      await loadCalendarMonth('2027-01');
      expect(state.cacheKeys.mock.lastCall?.[0]).not.toEqual(before);
    } finally { vi.useRealTimers(); }
  });

  it('retains verified full launches and Early Access without manufacturing detail pages', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));
    try {
      const launch = (rawgId: number, name: string, day: string) => ({
        ...item(name, 'day', day), rawgId, released: day, earlyAccess: true, platforms: ['PC'],
      });
      state.upcoming.mockResolvedValue({ source: 'rawg', fetchedAt: new Date().toISOString(), items: [
        launch(1021074, 'Always With You: Meow & Mystery', '2026-12-08'),
        launch(1020759, 'Elements Destiny', '2026-12-08'),
        launch(1020689, 'HavenCraft', '2026-12-09'),
        launch(1021323, 'Drillbot Delver', '2026-12-09'),
        launch(1021323, 'Other Edition', '2026-12-09'),
      ] });
      const { items } = await loadCalendarMonth('2026-12');
      expect(items).toHaveLength(5);
      expect(items.every(row => row.calendarHasDetailPage === false)).toBe(true);
      for (const title of ['Always With You: Meow & Mystery', 'Elements Destiny', 'Drillbot Delver']) {
        expect(items.find(game => game.title === title)).toMatchObject({ calendarEntryTag: 'Full release', releaseStatus: 'released' });
      }
      expect(items.find(game => game.title === 'HavenCraft')).toMatchObject({
        releaseStatus: 'early-access', calendarEntryTag: 'Early Access launch', developer: 'Dionic Software',
      });
      expect(items.find(game => game.title === 'Other Edition')?.releaseStatus).not.toBe('released');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses a fresh partial snapshot and only assigns confirmed days or months to December', async () => {
    state.upcoming.mockResolvedValue({ source: 'rawg', degraded: true, fetchedAt: new Date().toISOString(), items: [
      item('Confirmed Day', 'day', '2099-12-31'), item('Known Month', 'month', month),
      item('Quarter Window', 'quarter', '2099-Q4'), item('Year Window', 'year', '2099'),
    ] });
    const result = await loadCalendarMonth(month);
    expect(result.unavailable).toBe(true);
    expect(result.items.map(game => game.title)).toEqual(['Confirmed Day', 'Known Month']);
    expect(result.items[1].releaseTiming).toEqual({ precision: 'month', value: month });
  });

  it('filters before the requested output limit without losing later eligible titles', async () => {
    const query = state.catalogue();
    query.limit = vi.fn().mockReturnValue(query);
    query.abortSignal = () => Promise.resolve({ data: ['cancelled','delisted','released'].map((release_status,i) => ({
      id:String(i), title:'Event '+i, slug:'event-'+i, release_status, release_date:'2099-12-12', platforms:[], tags:[], genres:[],
    })), error:null });
    state.upcoming.mockResolvedValue({source:'rawg',fetchedAt:new Date().toISOString(),items:[]});
    const result = await loadCalendarMonth(month,1);
    expect(query.limit).toHaveBeenCalledWith(400);
    expect(result.items.map(i=>i.title)).toEqual(['Event 2']);
  });

  it('keeps an expired snapshot out and reports missing coverage', async () => {
    state.upcoming.mockResolvedValue({ source: 'rawg', degraded: true,
      fetchedAt: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
      items: [item('Old Claim', 'day', '2099-12-31')],
    });
    const result = await loadCalendarMonth(month);
    expect(result).toMatchObject({ items: [], unavailable: true });
  });

  it('distinguishes a rolling feed outside the requested month from an outage', async () => {
    state.upcoming.mockResolvedValue({ source: 'rawg', fetchedAt: new Date().toISOString(), items: [] });
    state.gx.mockResolvedValue({ source: 'empty', items: [], feedAvailable: true });
    expect(await loadCalendarMonth(month)).not.toHaveProperty('unavailable');
    state.gx.mockResolvedValue({ source: 'empty', items: [], feedAvailable: false });
    expect(await loadCalendarMonth(month)).toHaveProperty('unavailable', true);
  });

  it('keeps a canonical calendar match when the other lookup times out', async () => {
    state.upcoming.mockResolvedValue({ source: 'rawg', fetchedAt: new Date().toISOString(), items: [] });
    state.gx.mockResolvedValue({ source: 'live', items: [{
      slug: 'calendar-game', title: 'Calendar Game', releaseDate: '2099-12-12',
      cover: 'https://example.com/provider.jpg', platforms: [], genres: [],
    }] });
    const canonical = {
      id: 'canonical-calendar-game', slug: 'calendar-game', title: 'Calendar Game',
      release_date: '2099-12-12', cover_image: 'https://example.com/catalogue.jpg',
      release_status: 'released', platforms: ['PC'], genres: [], tags: [],
    };
    const contextQuery = (result: { data: unknown[] | null; error: Error | null }, rejected = false) => {
      const query = {
        select: () => query, in: () => query, limit: () => query,
        abortSignal: () => rejected ? Promise.reject(result.error) : Promise.resolve(result),
      };
      return query;
    };
    state.catalogue.mockReturnValueOnce(state.catalogue())
      .mockReturnValueOnce(contextQuery({ data: [canonical], error: null }))
      .mockReturnValueOnce(contextQuery({ data: null, error: new Error('timeout') }, true));
    const result = await loadCalendarMonth(month);
    expect(result).toMatchObject({
      unavailable: true,
      items: [{ slug: canonical.slug, title: canonical.title, platforms: ["PC"], coverImage: canonical.cover_image, calendarHasDetailPage: true }],
    });
  });

  it('asks the provider to filter by release month before applying the first-page limit', async () => {
    state.upcoming.mockResolvedValue({ source: 'rawg', hasNext: true,
      fetchedAt: new Date().toISOString(), items: [item('Late in Year', 'month', month)],
    });
    const result = await loadCalendarMonth(month);
    expect(state.upcoming).toHaveBeenCalledOnce();
    expect(state.upcoming.mock.calls[0][8]).toMatchObject({ calendar: true, snapshotOnly: true, releaseMonth: month });
    expect(result).toMatchObject({ unavailable: true, items: [{ title: 'Late in Year' }] });
  });

  it('lists a rated-for-public release without artwork and drops a provider record with a reviewed adult-only identity', async () => {
    const row = { id: 'canonical-calendar-game', slug: 'calendar-game', title: 'Calendar Game',
      release_date: '2099-12-12', cover_image: null, release_status: 'released', platforms: [], genres: [], tags: [] };
    const query = state.catalogue();
    query.abortSignal = () => Promise.resolve({ data: [row], error: null });
    state.upcoming.mockResolvedValue({ source: 'rawg', fetchedAt: new Date().toISOString(), items: [
      item('Taboo University Book Two', 'day', '2099-12-10'),
    ] });
    const result = await loadCalendarMonth(month);
    expect(result.items).toMatchObject([{ slug: row.slug, calendarHasDetailPage: true }]);
  });
});
