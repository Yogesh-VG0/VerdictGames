import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const denied = vi.hoisted(() => new Set<string>());
vi.mock('@/lib/catalogue-withdrawal-fallback', () => ({
  withdrawnCatalogueFallback: (path: string) => denied.has(path) ? {} : null,
}));
const calls = vi.hoisted(() => ({ directory: [] as Array<string | undefined>, hub: 0 }));
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => ({ from: () => {
  let directory = false;
  let byId = false;
  let after: string | undefined;
  let names: string[] = [];
  const query: Record<string, unknown> = {};
  for (const method of ['not', 'neq', 'order', 'limit', 'abortSignal']) query[method] = () => query;
  query.gt = (field: string, cursor: string) => { if (field === "developer") after = cursor; return query; };
  query.select = (columns: string) => { directory = columns === 'd:developer'; if (!directory) expect(columns.split(',')).toEqual(expect.arrayContaining(['is_adult','steam_app_id','rawg_id','igdb_id'])); return query; };
  query.in = (column: string, values: string[]) => { byId = column === 'id'; names = values; return query; };
  query.then = (resolve: (value: unknown) => unknown) => {
    if (directory) {
      calls.directory.push(after);
      const names = after === 'A Repeated Name' ? ['North Studio', 'North-Studio', 'South Studio'] : Array<string>(1000).fill('A Repeated Name');
      return Promise.resolve({ data: names.map(d => ({ d })), error: null }).then(resolve);
    }
    calls.hub++;
    if (byId) {
      expect(names).toEqual(['da6747a1-9066-4368-bc54-12e7363b14a3']);
      const game = {
        id: names[0], slug: 'a-way-out', title: 'A Way Out', developer: 'Electronic Arts',
        steam_app_id: 1222700, genres: ['Action'], platforms: ['PC'], tags: [],
        cover_image: 'https://images.igdb.com/cover.jpg', release_date: '2018-03-23', score: 80, review_count: 100,
      };
      return Promise.resolve({ data: [game, { ...game, id: 'other', slug: 'unrelated' }], error: null }).then(resolve);
    }
    if (names.includes('Hazelight Studios')) return Promise.resolve({ data: [], error: null }).then(resolve);
    return Promise.resolve({ data: [...names, 'Restricted'].map((name, index) => ({
      is_adult: name === 'Restricted',
      id: String(index), slug: name, title: name, developer: name, genres: ['Action'], platforms: ['PC'], tags: [],
      cover_image: 'https://images.igdb.com/cover.jpg', release_date: '2024-01-01', score: 80, review_count: 100,
    })), error: null }).then(resolve);
  };
  return query;
} }) }));

describe('developer directory cache', () => {
  it('reuses one directory across concurrent cold hubs and pages without losing aliases', async () => {
    const require = createRequire(import.meta.url);
    require('next/dist/server/node-environment');
    const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external');
    const { loadDeveloperHub } = await import('./developers');
    const entries = new Map<string, unknown>();
    const incrementalCache = {
      generateSimpleCacheKey: async (key: string) => key,
      get: async (key: string) => entries.get(key) ?? null,
      set: async (key: string, value: unknown) => { entries.set(key, { value, isStale: false }); },
    };
    async function read(slug: string) {
      const store: { route: string; incrementalCache: typeof incrementalCache; pendingRevalidates?: Record<string, Promise<unknown>> } = {
        route: '/developers/[slug]', incrementalCache,
      };
      const result: Awaited<ReturnType<typeof loadDeveloperHub>> = await workAsyncStorage.run(store, () => loadDeveloperHub(slug));
      await Promise.all(Object.values(store.pendingRevalidates ?? {}));
      return result;
    }
    const [north, south, duplicate] = await Promise.all([read('north-studio'), read('south-studio'), read('north-studio')]);
    expect(duplicate).toEqual(north);
    expect(north?.games.map(game => game.title)).toEqual(['North Studio', 'North-Studio']);
    expect(south?.gameCount).toBe(1);
    expect(south?.games[0]).toMatchObject({ title: 'South Studio', score: expect.any(Number), platforms: ['PC'] });
    for (const property of ['description', 'pros', 'headerImage', 'currentPlayers', 'performanceNotes']) {
      expect(south?.games[0]).not.toHaveProperty(property);
    }
    expect(await read('north-studio')).toEqual(north);
    denied.add('/game/North Studio');
    const reduced = await read('north-studio');
    expect(reduced?.gameCount).toBe(1);
    expect(reduced?.games[0].title).toBe('North-Studio');
    denied.add('/game/North-Studio');
    expect(await read('north-studio')).toBeNull();
    denied.add('/developers/south-studio');
    expect(await read('south-studio')).toBeNull();
    denied.clear();
    expect(await read('north-studio')).toEqual(north);
    expect(await read('../invalid')).toBeNull();
    expect(calls).toEqual({ directory: [undefined, 'A Repeated Name'], hub: 2 });
    // This studio has a reviewed sitemap destination but no stored name in the directory.
    const corrected = await read('hazelight-studios');
    expect(corrected?.name).toBe('Hazelight Studios');
    expect(corrected?.games.map(game => game.slug)).toEqual(['a-way-out']);
    expect(calls.hub).toBe(4);
  });
});
