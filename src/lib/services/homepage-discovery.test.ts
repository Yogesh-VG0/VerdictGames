import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  load: vi.fn(),
  cached: undefined as { value: unknown } | undefined,
  stale: false,
  refresh: undefined as Promise<unknown> | undefined,
}));
vi.mock('next/cache', () => ({
  unstable_cache: (read: () => Promise<unknown>, keys: string[]) => keys.some(key => key.startsWith('homepage-most-anticipated-')) ? async () => {
    const refresh = async () => {
      const value = await read();
      state.cached = { value };
      return value;
    };
    if (!state.cached) return refresh();
    if (state.stale) state.refresh = refresh().catch(() => undefined);
    return state.cached.value;
  } : read,
}));
vi.mock('@/lib/services/explore', () => ({ loadExplore: state.load }));

const now = Date.parse('2026-11-23T13:00:00Z');
const fetchedAt = new Date(now - 90 * 60000).toISOString();
const item = { rawgId: 973539, catalogueId: 'matched-fixture', slug: 'discovered-game', name: 'Discovered Game', released: '2027-03-31', tba: false, earlyAccess: true, releaseWindow: 'Mar 2027', image: 'https://media.rawg.io/media/games/fixture.jpg', added: 30, toplay: 7, genres: [] };
const snapshot = { items: [item], source: 'rawg', fetchedAt, degraded: false };
const unavailable = { data: [], fetchedAt: null, degraded: true };

describe('homepage discovery cache admission', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    state.load.mockReset();
    state.cached = undefined;
    state.stale = false;
    state.refresh = undefined;
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('caches a healthy dated snapshot, keeps verified identity and omits past releases', async () => {
    state.load.mockResolvedValue({
      ...snapshot,
      items: [item, { ...item, rawgId: 1, catalogueId: null, earlyAccess: false, releaseWindow: undefined, slug: 'provider-only-game', name: 'Provider Game' },
        { ...item, rawgId: 2, released: '2026-11-22' }],
    });
    const { loadHomepageMostAnticipatedWithStatus: read } = await import('./homepage');
    const result = await read();
    expect(result).toMatchObject({
      fetchedAt, degraded: false,
      data: [{ name: 'Provider Game', earlyAccess: false, added: 30, toplay: 7 }, { name: 'Discovered Game', earlyAccess: true, releaseWindow: 'Mar 2027' }],
    });
    expect(await read()).toEqual(result);
    expect(state.load).toHaveBeenCalledTimes(1);
    expect(state.load.mock.calls[0][5]).toBe('want-to-play');
  });

  it('keeps a usable last-known-good cache value and its original timestamp after refresh fails', async () => {
    state.load.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      ...snapshot, degraded: true, items: [{ ...item, name: 'Unverified partial result' }],
    });
    const { loadHomepageMostAnticipatedWithStatus: read } = await import('./homepage');
    const original = await read();
    state.stale = true;
    expect(await read()).toEqual(original);
    await state.refresh;
    state.stale = false;
    expect(await read()).toEqual(original);
    vi.mocked(Date.now).mockReturnValue(now + 12 * 3600000);
    expect(await read()).toEqual(unavailable);
  });

  it('omits degraded, expired, and unavailable reads without admitting them to the cache', async () => {
    state.load.mockResolvedValueOnce({ ...snapshot, degraded: true })
      .mockResolvedValueOnce({ ...snapshot, fetchedAt: '2026-11-22T12:50:00Z' })
      .mockResolvedValueOnce({ ...snapshot, source: 'catalogue' })
      .mockRejectedValueOnce(new Error('Controlled database failure'))
      .mockResolvedValueOnce({ ...snapshot, items: [] });
    const { loadHomepageMostAnticipatedWithStatus: read } = await import('./homepage');
    for (let i = 0; i < 4; i++) {
      expect(await read()).toEqual(unavailable);
      expect(state.cached).toBeUndefined();
    }
    expect(await read()).toEqual({ data: [], fetchedAt, degraded: false });
    expect(await read()).toEqual({ data: [], fetchedAt, degraded: false });
    expect(state.load).toHaveBeenCalledTimes(5);
  });

  it('omits a timed-out read and prevents its late result from entering the cache', async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    let finish!: (value: typeof snapshot) => void;
    let started!: () => void;
    const startedReading = new Promise<void>(resolve => { started = resolve; });
    state.load.mockImplementation(() => {
      started();
      return new Promise<typeof snapshot>(resolve => { finish = resolve; });
    });
    const { loadHomepageMostAnticipatedWithStatus: read } = await import('./homepage');
    const pending = read();
    await startedReading;
    controller.abort(new DOMException('Controlled discovery timeout', 'TimeoutError'));
    expect(await pending).toEqual(unavailable);
    finish(snapshot);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state.cached).toBeUndefined();
  });
});

it('uses only current, owned Steam activity for Picks and anonymous recommendations', async () => {
  const { getHomepageTopRatedScore, getHomepageRecommendationScore } = await import('./homepage');
  const row = { slug: 'fixture', steam_app_id: 730, release_date: '2019-01-01', score: 82, confidence: 0.8,
    review_count: 5000, current_players: 30000, players_updated_at: new Date().toISOString() } as import('@/lib/supabase/types').GameRow;
  for (const score of [getHomepageTopRatedScore, getHomepageRecommendationScore]) {
    const baseline = score({ ...row, current_players: 0 });
    expect(score(row)).toBeGreaterThan(baseline);
    expect(score({ ...row, players_updated_at: '2020-01-01' })).toBe(baseline);
    expect(score({ ...row, steam_app_id: null })).toBe(baseline);
    expect(score({ ...row, slug: 'counter-strike-global-offensive' })).toBe(baseline);
  }
});

it('fills twenty release slots after rating priority without admitting missing art',async()=>{
  const {prioritizeReleases}=await import('./homepage');
  const pool=Array.from({length:26},(_,i)=>({score:i>=19?83:0,reviewCount:i>=19?50:0,isProvisional:i<19,
    verdictLabel:'WORTH IT' as const,coverImage:i===0?'':'https://images.igdb.com/igdb/image/upload/t_cover_big/co'+i+'.jpg'}));
  const selected=prioritizeReleases(pool).slice(0,20);
  expect(selected).toHaveLength(20);
  expect(selected.every(x=>!!x.coverImage)).toBe(true);
  expect(selected.slice(0,7).every(x=>x.score===83)).toBe(true);
});
