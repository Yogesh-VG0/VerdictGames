import { afterEach, expect, it, vi } from 'vitest';
import { slugify } from '@/lib/utils/slugify';
import { buildDeveloperDirectory } from './developer-directory-snapshot.mjs';

const fakes = vi.hoisted(() => ({
  directory: vi.fn(), hub: vi.fn(), rows: vi.fn(),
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
    from: (table: string) => {
      if (table !== 'games') throw new Error('Unexpected hub table');
      let filter = "";
      const query = {
        select: (columns: string) => {
          if (columns === 'developer') throw new Error('Cold directory traversal is disabled in this mode');
          return query;
        },
        in: (_column: string, names: string[]) => { filter = _column; fakes.hub(names); return query; },
        not: () => query, neq: () => query, gte: () => query, lte: () => query,
        order: (key: string) => { if (!filter) filter = key; return query; }, limit: () => query,
        abortSignal: async () => ({ data: fakes.rows(filter) ?? [safe, { ...safe, id: 'unsafe', description: 'Hentai game.' }], error: null }),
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

it('keeps the Hazelight link populated before and after the A Way Out credit correction', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  const game = { ...safe, id:'da6747a1-9066-4368-bc54-12e7363b14a3', slug:'a-way-out', steam_app_id:1222700, developer:'Electronic Arts' };
  const sibling = { ...safe, slug:'it-takes-two', developer:'Hazelight' };
  for (const stored of [false, true]) {
    const corrected = { ...game, developer:'Hazelight Studios' };
    fakes.rows.mockImplementation(filter => filter === 'id' ? [game] : stored ? [corrected, sibling] : [sibling]);
    for (const slug of ['hazelight', 'hazelight-studios']) {
      const hub = await loadDeveloperHub(slug);
      expect(hub?.slug).toBe('hazelight');
      expect(hub?.name).toBe('Hazelight Studios');
      expect(hub?.games.map(g=>g.slug).sort()).toEqual(['a-way-out','it-takes-two']);
    }
  }
  for (const change of [{ steam_app_id:1 }, { slug:'other' }, { developer:'Changed' }, { is_adult:true }]) {
    fakes.rows.mockImplementation(filter => filter === 'id' ? [{...game,...change}] : []);
    expect(await loadDeveloperHub('hazelight')).toBeNull();
  }
});

it('resolves the existing Valheim hub even after the corrected name replaces the legacy credit', async () => {
  vi.stubEnv('DEVELOPER_DIRECTORY_SNAPSHOT_ENABLED', 'true');
  fakes.directory.mockResolvedValue({ data: { payload: directory(Date.now()) } });
  for (const developer of ['Dvoid', 'Iron Gate Studio']) {
    const row = { ...safe, id:'1c43ab96-9e09-494d-86d8-50376b90d906', slug:'valheim', steam_app_id:892970, developer };
    fakes.rows.mockImplementation(filter => filter === 'developer' ? [row] : []);
    const result = await loadDeveloperHub('dvoid');
    expect(result?.name).toBe('Iron Gate Studio');
    expect(result?.games.map(g=>g.slug)).toEqual(['valheim']);
    expect(fakes.hub).toHaveBeenCalledWith(expect.arrayContaining([developer]));
    for (const change of [{ slug:'other' }, { steam_app_id:1 }, { developer:'Dvoid', id:'unrelated' }]) {
      fakes.rows.mockImplementation(filter => filter === 'developer' ? [{...row,...change}] : []);
      expect(await loadDeveloperHub('dvoid')).toBeNull();
    }
  }
});
