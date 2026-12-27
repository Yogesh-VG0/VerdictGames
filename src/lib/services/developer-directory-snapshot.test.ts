import { afterEach, expect, it, vi } from 'vitest';
import { slugify } from '@/lib/utils/slugify';
import { buildDeveloperDirectory } from './developer-directory-snapshot.mjs';

const fakes = vi.hoisted(() => ({
  distinct: vi.fn(), directory: vi.fn(), hub: vi.fn(), rows: vi.fn(),
}));
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown) => fn }));
vi.mock('@/lib/supabase/server', () => ({
  getServerSupabase: () => ({
    from: (table: string) => {
      if (table !== 'gx_cache') throw new Error('Unexpected directory table');
      const query = { select: () => query, eq: () => query, abortSignal: () => query, maybeSingle: fakes.directory };
      return query;
    },
  }),
}));
vi.mock('@/lib/supabase/public', () => ({
  getPublicSupabase: () => ({
    rpc: (name: string) => {
      expect(name).toBe('studio_directory_names_v1');
      return { abortSignal: fakes.distinct };
    },
    from: (table: string) => {
      if (table !== 'games') throw new Error('Unexpected hub table');
      let filter = "";
      const query = {
        select: (columns: string) => {
          if (columns === 'developer') throw new Error('Cold directory traversal is disabled in this mode');
          return query;
        },
        in: (_column: string, names: string[]) => { filter = _column; fakes.hub(names); return query; },
        filter: (column: string, operator: string, pattern: string) => {
          expect(column).toBe('developer');
          expect(operator).toBe(pattern.startsWith('^') ? 'match' : 'ilike');
          filter = 'pattern';
          return query;
        },
        not: () => query, neq: () => query, gte: () => query, lte: () => query,
        order: (key: string) => { if (!filter) filter = key; return query; }, limit: () => query,
        abortSignal: async () => ({ data: (await fakes.rows(filter)) ?? [safe, { ...safe, id: 'unsafe', description: 'Hentai game.' }], error: null }),
      };
      return query;
    },
  }),
}));
import { loadDeveloperHub } from './developers';

const safe = {
  id: 'game-id', slug: 'game', title: 'Fixture game', developer: 'Studio A', cover_image: 'https://images.igdb.com/cover.jpg',
  platforms: ['PC'], genres: ['Action'], tags: [], description: 'A public game description.', release_date: '2024-01-01',
  review_count: 100, score: 80,
};
const directory = (instant: number) => buildDeveloperDirectory([
  safe, { ...safe, developer: 'Studio-A' },
], instant, slugify);

afterEach(() => {
  vi.unstubAllEnvs();
  fakes.rows.mockReset();
  fakes.distinct.mockReset();
  vi.clearAllMocks();
});

it('uses one directory point read, preserves aliases and verifies live game eligibility', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  const result = await loadDeveloperHub('studio-a');
  expect(fakes.directory).toHaveBeenCalledTimes(1);
  expect(fakes.hub).toHaveBeenCalledExactlyOnceWith(['Studio A', 'Studio-A']);
  expect(result?.gameCount).toBe(1);
  expect(result?.games.map(game => game.id)).toEqual(['game-id']);
});

it('fails safely on an expired generation and does not scan the catalogue', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now() - 3600_001) } });
  await expect(loadDeveloperHub('studio-a')).rejects.toThrow('Developer directory snapshot unavailable');
  expect(fakes.hub).not.toHaveBeenCalled();
});

it('does not use inherited object properties as developer names', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  expect(await loadDeveloperHub('constructor')).toBeNull();
  expect(fakes.hub).not.toHaveBeenCalled();
});

it('finds a reviewed developer absent from the directory and rejects stale identity matches', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  const game = { ...safe, id: '1dd9ef7e-3348-42f6-abcb-cacee60e2684', slug: 'going-medieval',
    steam_app_id: 1029780, developer: 'Eipix Entertainment' };
  fakes.rows.mockImplementation(filter => filter === 'id' ? [game] : []);
  const hub = await loadDeveloperHub('foxy-voxel');
  expect(hub?.name).toBe('Foxy Voxel');
  expect(hub?.games.map(g => g.slug)).toEqual(['going-medieval']);
  expect(fakes.hub).toHaveBeenCalledWith([game.id]);
  game.steam_app_id = 100;
  expect(await loadDeveloperHub('foxy-voxel')).toBeNull();
});

it('resolves reviewed missing and publisher credits through the protected ID lookup', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  for (const [id, slug, steam_app_id, developer, hub, studio] of [
    ['3e00072a-771b-441a-9c0a-9da5eb895986','the-incredible-adventures-of-van-helsing-ii',272470,'','neocoregames','NeocoreGames'],
    ['967e2499-952d-4445-aa38-63d39b1f1613','overcooked',448510,'Team17 Digital','ghost-town-games-ltd','Ghost Town Games Ltd.'],
  ] as const) {
    const game = {...safe, id, slug, steam_app_id, developer};
    fakes.rows.mockImplementation(filter => filter === 'id' ? [game] : []);
    const result = await loadDeveloperHub(hub);
    expect(result?.name).toBe(studio);
    expect(result?.games.map(row=>row.slug)).toEqual([slug]);
  }
});

it('finds co-developer hubs without admitting a different edition, unsafe content or changed credit', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  for (const [id, slug, steam_app_id, developer, hub, name] of [
    ['2aa4e805-67c2-4328-9adc-1af78c2e337e','ball-x-pit',2062430,'Kenny Sun','kenny-sun-and-friends','Kenny Sun and Friends'],
    ['4e101686-0892-4775-97f1-5b1608bf5ab7','monster-loves-you',226740,'Radial Games','dejobaan-games','Dejobaan Games'],
    ['7f1a292a-7c7f-4293-9727-5cabd8cd770a','castlevania-anniversary-collection',1018010,'Konami Digital Entertainment','m2','M2'],
  ] as const) {
    const game = {...safe, id, slug, steam_app_id, developer};
    fakes.rows.mockImplementation(filter => filter === 'id' ? [game] : []);
    const result = await loadDeveloperHub(hub);
    expect(result?.name).toBe(name);
    expect(result?.games.map(row=>row.slug)).toEqual([slug]);
    for (const change of [{steam_app_id:1},{developer:'Changed'},{description:'Hentai game.'},{cover_image:null}]) {
      fakes.rows.mockImplementation(filter => filter === 'id' ? [{...game,...change}] : []);
      expect(await loadDeveloperHub(hub)).toBeNull();
    }
  }
});

it('resolves a just-published studio missing from the hourly alias directory', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  const game = { ...safe, developer: 'Fresh Studio' };
  fakes.rows.mockImplementation(filter => filter === 'release_date' ? [{d:game.developer},{d:null}]
    : filter === 'developer' && fakes.hub.mock.calls.length ? [game] : []);
  const hub = await loadDeveloperHub('fresh-studio');
  expect(hub?.games.map(row => row.slug)).toEqual(['game']);
  expect(fakes.hub).toHaveBeenCalledWith(['Fresh Studio']);
});

it('never fabricates a studio or admits an unsafe game on a directory miss', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  fakes.rows.mockImplementation(filter => filter === 'release_date' ? [{d:'New Developer'}]
    : fakes.hub.mock.calls.length ? [{...safe,developer:'New Developer',description:'Hentai game.'}] : []);
  expect(await loadDeveloperHub('unrelated')).toBeNull();
  expect(fakes.hub).not.toHaveBeenCalled();
  expect(await loadDeveloperHub('new-developer')).toBeNull();
});

it('shares one invoker read across concurrent studios and preserves database spelling order', async () => {
  vi.stubEnv('DEVELOPER_DISTINCT_RPC_ENABLED', 'true');
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  fakes.distinct.mockResolvedValue({ data: ['Studio-A', 'Studio A', 'Other'] });
  const hubs = await Promise.all(['studio-a', 'other'].map(slug => loadDeveloperHub(slug)));
  expect(fakes.distinct).toHaveBeenCalledTimes(1);
  expect(fakes.hub).toHaveBeenCalledWith(['Studio-A', 'Studio A']);
  expect(fakes.hub).toHaveBeenCalledWith(['Other']);
  expect(hubs[0]?.games.map(game => game.id)).toEqual(['game-id']);
  expect(fakes.directory).not.toHaveBeenCalled();
});

it('keeps a protected snapshot authoritative even if both switches are set', async () => {
  vi.stubEnv('DEVELOPER_DISTINCT_RPC_ENABLED', 'true');
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now() - 3600_001) } });
  await expect(loadDeveloperHub('studio-a')).rejects.toThrow('snapshot unavailable');
  expect(fakes.distinct).not.toHaveBeenCalled();
});

it('rejects truncated, corrupt or failed reads without scanning again and recovers on retry', async () => {
  vi.stubEnv('DEVELOPER_DISTINCT_RPC_ENABLED', 'true');
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  for (const data of [null, {}, ['Studio A', null], [''], ['Studio A', 'Studio A'],
    ['a'.repeat(1001)], Array.from({ length: 20_001 }, (_, i) => String(i))]) {
    fakes.distinct.mockResolvedValueOnce({ data });
    await expect(loadDeveloperHub('studio-a')).rejects.toThrow('incomplete studio directory');
  }
  fakes.distinct.mockResolvedValueOnce({ error: new Error('statement timeout') });
  await expect(loadDeveloperHub('studio-a')).rejects.toThrow('statement timeout');
  expect(fakes.rows).not.toHaveBeenCalled();
  expect(fakes.hub).not.toHaveBeenCalled();
  fakes.distinct.mockResolvedValueOnce({ data: ['Studio A'] });
  expect((await loadDeveloperHub('studio-a'))?.gameCount).toBe(1);
});

it('waits for the complete directory when the slow-path pattern lookup reaches the overflow row', async () => {
  vi.stubEnv('DEVELOPER_DISTINCT_RPC_ENABLED', 'false');
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  vi.useFakeTimers();
  try {
    fakes.rows.mockImplementation(filter => {
      if (filter === 'pattern') return Array(401).fill({ d: 'Studio A' });
      if (filter === 'developer' && !fakes.hub.mock.calls.length) {
        return new Promise(resolve => setTimeout(() => resolve([{ d: 'Studio A' }, { d: 'Studio-A' }]), 800));
      }
      return [safe];
    });
    const result = loadDeveloperHub('studio-a');
    await vi.advanceTimersByTimeAsync(650);
    expect(fakes.rows).toHaveBeenCalledWith('pattern');
    expect(fakes.hub).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect((await result)?.gameCount).toBe(1);
    expect(fakes.hub).toHaveBeenCalledExactlyOnceWith(['Studio A', 'Studio-A']);
    expect(fakes.distinct).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('shares the optional alias query per slug and freshness mode during a cold burst', async () => {
  vi.stubEnv('DEVELOPER_DISTINCT_RPC_ENABLED', 'false');
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'false');
  vi.useFakeTimers();
  try {
    fakes.rows.mockImplementation(filter => {
      if (filter === 'pattern') return [{ d: 'Studio A' }];
      if (!fakes.hub.mock.calls.length) {
        return new Promise(resolve => setTimeout(() => resolve([{ d: 'Studio A' }]), 800));
      }
      return [safe];
    });
    const reads = Promise.all(Array.from({ length: 12 }, (_, i) => loadDeveloperHub('studio-a', i % 2 === 0)));
    await vi.advanceTimersByTimeAsync(650);
    expect((await reads).every(hub => hub?.games[0]?.id === safe.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(fakes.rows.mock.calls.filter(([filter]) => filter === 'pattern')).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
