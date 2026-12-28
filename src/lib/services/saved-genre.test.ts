import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { loadExplore } from './explore';
import { savedGenrePage } from './saved-genre';

const mock = vi.hoisted(() => ({
  rpc: vi.fn(), cache: vi.fn(), from: vi.fn(), fetch: vi.fn(), checked: vi.fn(),
}));
vi.mock('./explore-query', () => ({ readCataloguePage: mock.rpc }));
vi.mock('./public-verdict-ranks', () => ({ checkedExclusions: mock.checked, rankColumns: 'id,slug,title' }));
vi.mock('next/cache', () => ({
  unstable_cache: (read: (...args: unknown[]) => unknown, keys: string[]) =>
    (...args: unknown[]) => keys.includes('discovery-public-v11')
      ? Promise.resolve(mock.cache() ?? read(...args)) : read(...args),
}));
vi.mock('../supabase/public', () => ({ getPublicSupabase: () => ({ from: mock.from }) }));

const games = Array.from({ length: 45 }, (_, i) => ({
  id: String(i), slug: 'game-' + i, title: 'Game ' + i, release_date: '2023-01-01',
  genres: ['Action'], platforms: ['PC'], tags: [], description: 'A game', is_adult: false,
  explore_primary_safe: true, review_count: 100 - i, score: 80, release_status: 'released',
}));
const pack = (rows = games) => gzipSync(JSON.stringify({
  rows: rows.map(g => ({ id: g.id, slug: g.slug,
    postings: [['genre',g.genres[0].toLowerCase()],['platform',g.platforms[0].toLowerCase()]] })),
  browse: rows.map((_,i) => i),
})).toString('base64');

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERDICT_VERIFIED_HOME','1');
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('VERDICT_SUPABASE_DISCOVERY','1');
  mock.checked.mockReturnValue([]);
  mock.rpc.mockRejectedValue({ code: '57014' });
  mock.cache.mockReturnValue(pack());
  mock.from.mockImplementation(() => {
    const q = { select: vi.fn().mockReturnThis(), in: mock.fetch, limit: vi.fn().mockReturnThis(),
      abortSignal: async () => ({ data: games.filter(g => mock.fetch.mock.lastCall?.[1].includes(g.id)).reverse(), error: null }) };
    mock.fetch.mockReturnValue(q);
    return q;
  });
});
afterEach(() => vi.unstubAllEnvs());

it.each([20,40])('uses one exact page of %i from saved Browse after a default genre timeout', async size => {
  const result = await loadExplore('genre',2,size,2025,'action','default','PC');
  expect(result).toMatchObject({ degraded:true, page:2, pageSize:size, count:45, hasNext:size === 20 });
  expect(result.notice).toContain('Browse order');
  expect(result.items.map(g => g.slug)).toEqual(games.slice(size,2*size).map(g => g.slug));
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  expect(mock.from).toHaveBeenCalledTimes(1);
  expect(mock.fetch).toHaveBeenCalledWith('id',games.slice(size,2*size).map(g => g.id));
});

it('never starts a full build or a database read when neither window is saved', async () => {
  mock.cache.mockReturnValue(undefined);
  await expect(savedGenrePage('Action','',1,20)).rejects.toThrow('No saved snapshot');
  expect(mock.cache).toHaveBeenCalledTimes(2);
  expect(mock.from).not.toHaveBeenCalled();
});

it('requires exact platform and genre and refuses a changed identity', async () => {
  expect(await savedGenrePage('Action','PlayStation 5',1,20)).toBeNull();
  expect(await savedGenrePage('Adventure','',1,20)).toBeNull();
  expect(mock.from).not.toHaveBeenCalled();
  mock.cache.mockReturnValue(pack([{ ...games[0], slug:'stale' }]));
  expect(await savedGenrePage('Action','',1,20)).toBeNull();
});

it('refuses missing visibility evidence and does not degrade unrelated failures', async () => {
  mock.checked.mockImplementation(() => { throw Error('visibility'); });
  await expect(savedGenrePage('Action','',1,20)).rejects.toThrow('visibility');
  await expect(loadExplore('genre',1,20,2025,'action','rating')).rejects.toMatchObject({ code:'57014' });
  mock.rpc.mockRejectedValue({ code:'42501' });
  await expect(loadExplore('genre',1,20,2025,'action')).rejects.toMatchObject({ code:'42501' });
  expect(mock.cache).not.toHaveBeenCalled();
  expect(mock.from).not.toHaveBeenCalled();
});


it('keeps Browse tag semantics, exact filters and the prior saved window on a cold current miss', async () => {
  mock.cache.mockReturnValueOnce(undefined).mockReturnValue(pack([games[0]]));
  const provide = (fields: Record<string,unknown>) => mock.from.mockReturnValueOnce({
    select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    abortSignal: async () => ({ data: [{ ...games[0], ...fields }], error: null }),
  });
  provide({ genres: ['Adventure'], tags: ['Action'] });
  const page = await loadExplore('genre',1,20,2025,'action','default','PC');
  expect(page.notice).toContain('genre and tag matches');
  expect(page.items.map(item => item.slug)).toEqual(['game-0']);
  expect(mock.cache).toHaveBeenCalledTimes(2);
  for (const change of [
    { genres: ['Other'] }, { platforms: ['Android'] }, { is_adult: true },
    { release_status: 'cancelled' }, { explore_primary_safe: false },
  ]) {
    provide(change);
    expect(await savedGenrePage('Action','PC',1,20)).toBeNull();
  }
});

it('refuses an incomplete or failed RLS read and never retries it', async () => {
  for (const reply of [{data: games.slice(1,20),error:null}, {data:null,error:{code:'57014'}}]) {
    mock.from.mockReturnValueOnce({
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
      abortSignal: async () => reply,
    });
    await expect(loadExplore('genre',1,20,2025,'action')).rejects.toMatchObject({ code:'57014' });
  }
  expect(mock.from).toHaveBeenCalledTimes(2);
});
