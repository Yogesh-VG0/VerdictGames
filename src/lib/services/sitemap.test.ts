import { afterEach, describe, expect, it, vi } from 'vitest';

const denied = vi.hoisted(() => new Set<string>());
vi.mock('@/lib/catalogue-withdrawal-fallback', () => ({
  withdrawalRevision: 'fixture-revision',
  withdrawnCatalogueFallback: (path: string) => denied.has(path) ? {} : null,
}));
const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  getServerSupabase: () => ({
    rpc: () => ({
      abortSignal: async () => ({
        data: {
          version: 2, complete: true, count: 8, sitemapRevision: '1', withdrawalRevision: '1',
          paths: ['/game/public', '/developers/studio', '/developers/unknown', '/developers/iron-gate-studio', '/developers/hazelight', '/developers/hazelight-studios', '/lists/changed', '/profile/removed'],
        },
      }),
    }),
  }),
}));
const cache = vi.hoisted(() => vi.fn((read: unknown, keys: string[]) => {
  expect(keys.length).toBeGreaterThan(0);
  return read;
}));
vi.mock('next/cache', () => ({ unstable_cache: cache }));
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => ({ from }) }));
import { loadSitemap } from './sitemap';

function project(columns: string, rows: Record<string, unknown>[]) {
  return rows.map(row => Object.fromEntries(columns.split(',').map(field => {
    const [alias, name] = field.split(':');
    return [alias, row[name] ?? null];
  })));
}

describe('cold sitemap reads', () => {
  afterEach(() => {
    denied.clear();
    vi.unstubAllEnvs();
    from.mockReset();
    cache.mockClear();
    vi.useRealTimers();
  });

  it('keeps community paths out of the catalogue even for older certified snapshots', async () => {
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'true');
    const urls = (await loadSitemap()).map(page => new URL(page.url).pathname);
    expect(urls).toContain('/game/public');
    expect(urls).toContain('/developers/studio');
    expect(urls).toContain('/developers/dvoid');
    expect(urls.filter(p => p.startsWith('/developers/hazelight'))).toEqual(['/developers/hazelight']);
    expect(urls).not.toContain('/developers/iron-gate-studio');
    expect(urls).not.toContain('/developers/unknown');
    expect(urls.filter(path => /^\/(profile|lists)\//.test(path))).toEqual([]);
    expect(from).not.toHaveBeenCalled();
  });

  it('filters settled withdrawals from certified game and studio URLs', async () => {
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'true');
    denied.add('/game/public');
    denied.add('/developers/dvoid');
    denied.add('/developers/studio');
    const paths = (await loadSitemap()).map(page => new URL(page.url).pathname);
    expect(paths).not.toContain('/game/public');
    expect(paths).not.toContain('/developers/dvoid');
    expect(paths).not.toContain('/developers/studio');
  });

  it('checks explicit safety flags and withdrawals before deriving studios or caching the directory', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    denied.add('/game/removed');
    denied.add('/developers/retired');
    const rows = ['removed', 'hidden', 'eligible', 'second', 'third'].map((slug, i) => ({
      id: String(i), title: slug, slug, developer: i === 2 ? 'Retired' : slug, cover_image: '/art',
      score: [80, 50, 49, 50, 80][i], is_adult: i === 1, explore_primary_safe: true,
    }));
    let selected = '';
    const query = {
      select: (s: string) => { selected = s; return query; },
      order: () => query, limit: () => query,
      abortSignal: async () => ({ data: project(selected, rows), error: null }),
    };
    from.mockReturnValue(query);
    const entries = (await loadSitemap()).filter(row => /^\/(game|developers)\//.test(new URL(row.url).pathname));
    expect(entries.map(row => [new URL(row.url).pathname, row.priority, row.changeFrequency])).toEqual([
      ['/game/eligible', 0.7, 'weekly'], ['/game/second', 0.8, 'weekly'], ['/game/third', 0.9, 'weekly'],
      ['/developers/second', 0.6, 'weekly'], ['/developers/third', 0.6, 'weekly'],
    ]);
    expect(selected).toContain('rawg_id');
    expect(selected).toContain('igdb_id');
    expect(cache.mock.calls[0][1]).toContain('fixture-revision');
  });

  it('reads descriptions only for unclassified and non-primary games and rejects incomplete evidence', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    const rows = [true, false, null].map((safe, i) => ({
      id: String(i), slug: 'item-' + i, title: 'Item ' + i, explore_primary_safe: safe,
      cover_image: '/art', developer: 'Studio ' + i, score: 50,
    }));
    const full = [
      { ...rows[1], slug: 'current', description: 'A special edition' },
      { ...rows[2], description: 'Explicit sexual content' },
    ];
    const ids = vi.fn();
    const columns: string[] = [];
    from.mockImplementation(() => {
      let detail = false;
      const query = {
        select: (s: string) => { columns.push(s); detail = s.includes('description'); return query; },
        in: (key: string, values: string[]) => { ids(key, values); return query; },
        order: () => query, limit: () => query,
        abortSignal: async () => ({ data: project(columns.at(-1)!, detail ? full : rows), error: null }),
      };
      return query;
    });
    const paths = (await loadSitemap()).map(page => new URL(page.url).pathname);
    expect(columns).toHaveLength(2);
    expect(columns[0]).not.toContain('description');
    expect(ids).toHaveBeenCalledWith('id', ['1', '2']);
    expect(paths.filter(path => path.startsWith('/game/'))).toEqual(['/game/item-0', '/game/current']);
    expect(paths).not.toContain('/developers/studio-2');
    full.pop();
    await expect(loadSitemap()).rejects.toThrow('Incomplete discovery classification');
  });

  it('changes the catalogue key at the UTC boundary even on a quiet site', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    const query = {
      select: () => query, order: () => query, limit: () => query,
      abortSignal: async () => ({ data: [], error: null }),
    };
    from.mockReturnValue(query);
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const time of ['03:30:00', '09:29:59', '09:30:00']) {
      vi.setSystemTime(new Date('2026-12-23T' + time + 'Z'));
      await loadSitemap();
    }
    const keys = cache.mock.calls.map(call => call[1]);
    expect(keys).toHaveLength(3);
    expect(cache).toHaveBeenCalledWith(expect.any(Function), expect.any(Array),
      { revalidate: 21600, tags: ['public-explore'] });
    expect(keys[0]).toEqual(keys[1]);
    expect(keys[2]).not.toEqual(keys[1]);
  });

  it('includes both credited studios on the direct sitemap for the exact safe game', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    const game = { id:'4e101686-0892-4775-97f1-5b1608bf5ab7', slug:'monster-loves-you',
      title:'Monster Loves You!', steam_app_id:226740, developer:'Radial Games', explore_primary_safe: true, cover_image:'https://example.com/game.jpg' };
    let fields = '';
    const query = {
      select: (value: string) => { fields = value; return query; }, order: () => query, limit: () => query,
      abortSignal: async () => ({ data: project(fields, [game]), error:null }),
    };
    from.mockReturnValue(query);
    const paths = (await loadSitemap()).map(page => new URL(page.url).pathname);
    expect(paths).toContain('/developers/radial-games');
    expect(paths).toContain('/developers/dejobaan-games');
    game.steam_app_id = 1;
    expect((await loadSitemap()).map(page => new URL(page.url).pathname)).not.toContain('/developers/dejobaan-games');
  });

  it('matches directory membership while retaining games without a known or unambiguous developer', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    const rows = ['Unknown', 'ArenaNet®', 'ArenaNet', '5pb.', '5pb', 'POPPY WORKS.', 'Poppy Works', 'Other', 'Other.']
      .map((developer, i) => ({ developer, id: String(i), title: 'Game ' + i, slug: 'game-' + i, explore_primary_safe: true, cover_image: '/art' }));
    let fields = '';
    const query = {
      select: (value: string) => { fields = value; return query; }, order: () => query, limit: () => query,
      abortSignal: async () => ({ data: project(fields, rows), error: null }),
    };
    from.mockReturnValue(query);
    const paths = (await loadSitemap()).map(page => new URL(page.url).pathname);
    expect(paths.filter(path => path.startsWith('/developers/'))).toEqual([
      '/developers/arenanet', '/developers/5pb', '/developers/poppy-works',
    ]);
    expect(paths.filter(path => path.startsWith('/game/'))).toHaveLength(rows.length);
  });

  it('coalesces concurrent catalogue scans and retries after a failed scan', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
    vi.stubEnv('SITEMAP_SNAPSHOT_ENABLED', 'false');
    let rejectGames = true;
    from.mockImplementation((table: string) => {
      const query = {
        select: () => query, order: () => query, eq: () => query, limit: () => query,
        abortSignal: async () => table === 'games' && rejectGames
          ? { data: null, error: new Error('Timed out') }
          : { data: [], error: null },
      };
      return query;
    });
    const failed = await Promise.allSettled([loadSitemap(), loadSitemap(), loadSitemap()]);
    expect(failed.every(result => result.status === 'rejected')).toBe(true);
    expect(from.mock.calls.map(([table]) => table)).toEqual(['games']);
    rejectGames = false;
    const a = await Promise.all([loadSitemap(), loadSitemap(), loadSitemap()]);
    expect(a[0].length).toBeGreaterThan(0);
    expect(a).toEqual([a[0], a[0], a[0]]);
    expect(from).toHaveBeenCalledTimes(2);
  });
});
