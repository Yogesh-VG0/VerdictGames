import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { currentHomepageSignal } from './homepage-budget';

const state = vi.hoisted(() => ({ reads: 0, active: 0, peak: 0, aborted: 0, stall: false, dealsReads: 0, heroPools: 0,
  heroSource: undefined as Record<string, unknown>[] | undefined, rows: [] as Record<string, unknown>[] }));
vi.mock('@/lib/services/upcoming-snapshot', () => ({ readCachedUpcomingSnapshot: async () => ({ results: [] }) }));
vi.mock('@/lib/services/community-ranking', () => ({ readHomepageReleaseRanking: async () => null }));
vi.mock('@/lib/services/gx-feeds', () => ({ GX_FEEDS_API_CACHE_CONTROL: 's-maxage=300', loadHomepageDeals: async () => {
  state.dealsReads++;
  throw new Error('Deals snapshot unavailable');
} }));
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => ({ from: () => {
  const chain: Record<string, unknown> = {};
  let limit = 0;
  let ids: string[] | undefined;
  chain.limit = (value: number) => { limit = value; return chain; };
  chain.in = (column: string, values: string[]) => { if (column === 'id') ids = values; return chain; };
  for (const key of ['select', 'eq', 'not', 'neq', 'gte', 'lte', 'lt', 'gt', 'order', 'or', 'abortSignal']) {
    chain[key] = () => chain;
  }
  chain.then = async (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
    state.reads++;
    state.peak = Math.max(state.peak, ++state.active);
    try {
      await delay(state.stall ? 30_000 : 8, undefined, { signal: currentHomepageSignal() });
      if (limit === 152) state.heroPools++;
      const data = limit === 20 && ids
        ? (state.heroSource ?? state.rows).filter(row => ids?.includes(String(row.id))) : state.rows;
      return resolve({ data, error: null });
    } catch (error) {
      state.aborted++;
      return reject(error);
    } finally {
      state.active--;
    }
  };
  return chain;
} }) }));

describe('homepage rail cache using the installed Next.js implementation', () => {
  it('fills the last hero slot from the same query after missing artwork is excluded', async () => {
    createRequire(import.meta.url)('next/dist/server/node-environment');
    const { fetchHeroCandidates } = await import('./homepage');
    const [fixture] = JSON.parse(readFileSync(new URL('../../../scripts/fixtures/public-games.json', import.meta.url), 'utf8'));
    const rows = Array.from({ length: 14 }, (_, index) => ({
      ...fixture, id: String(index), steam_app_id: index + 1,
      header_image: 'https://images.igdb.com/igdb/image/upload/t_1080p/arfixture.jpg',
      slug: `sample-game-${index}`, title: `Sample Game ${index}`,
      release_date: new Date(Date.now() - (index === 13 ? 900 : 30) * 86400000).toISOString().slice(0, 10),
      release_status: 'released', current_players: 8000, players_updated_at: new Date().toISOString(),
    }));
    try {
      state.rows = rows.map((row, index) => index === 12 ? { ...row, header_image: row.cover_image } : row);
      expect((await fetchHeroCandidates(13)).map(game => game.slug)).toContain(rows[13].slug);
      expect(state.heroPools).toBe(1);
      expect(state.reads).toBe(3);
    } finally {
      state.rows = [];
      state.reads = state.peak = state.heroPools = 0;
    }
  });

  it('reuses available rails during a fill and coalesces concurrent cold reads', async () => {
    const require = createRequire(import.meta.url);
    require('next/dist/server/node-environment');
    const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external');
    const { unstable_cache } = require('next/cache');
    const { fetchHomepageData, loadHomepageDataWithStatus } = await import('./homepage');
    const { withHomepageTimings } = await import('./homepage-timing');
    const fixture = JSON.parse(readFileSync(new URL('../../../scripts/fixtures/public-games.json', import.meta.url), 'utf8'));
    state.rows = Array.from({ length: 16 }, (_, index) => ({
      ...fixture[index % fixture.length],
      updated_at: '2026-12-01T00:00:00Z',
      id: String(index),
      title: `Fixture Game ${index}`,
      steam_app_id: 10_000 + index,
      score: 91,
      verdict_score: 91,
      confidence: 0.9,
      review_count: 50_000,
      steam_total_count: 50_000,
      current_players: 8_000,
      players_updated_at: new Date().toISOString(),
      release_status: 'released',
      is_provisional: false,
      header_image: 'https://images.igdb.com/igdb/image/upload/t_1080p/arfixture.jpg',
      release_date: new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10),
    }));
    const entries = new Map<string, { value: unknown; isStale: boolean }>();
    const incrementalCache = {
      generateSimpleCacheKey: async (key: string) => key,
      get: async (key: string) => entries.get(key) ?? null,
      set: async (key: string, value: unknown) => { entries.set(key, { value, isStale: false }); },
    };
    async function request<T>(read: () => Promise<T>) {
      const store: { route: string; incrementalCache: typeof incrementalCache; pendingRevalidates?: Record<string, Promise<unknown>> } = {
        route: '/api/homepage', incrementalCache,
      };
      const response = await workAsyncStorage.run(store, read) as T;
      await Promise.all(Object.values(store.pendingRevalidates ?? {}));
      return response;
    }

    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'isolated-test');
    try {
      const started = performance.now();
      const [cold, concurrent] = await Promise.all([request(loadHomepageDataWithStatus), request(loadHomepageDataWithStatus)]);
      const coldMs = performance.now() - started;
      const coldReads = state.reads;
      expect(cold).toEqual(concurrent);
      expect(cold.degraded).toBe(false);
      expect(cold.data.hero.length).toBeGreaterThan(0);
      expect(coldReads).toBeGreaterThan(0);
      expect(state.peak).toBeLessThanOrEqual(3);

      if (process.env.HOMEPAGE_REPLAY_REPORT === '1') {
        const { decodePublic } = await import('./compact-public-cache');
        for (const [key,entry] of entries) {
          if (!key.includes('public-json-gz1')) continue;
          const body=(entry.value as { data: { body:string } }).data.body;
          const value=decodePublic(JSON.parse(body));
          console.info(JSON.stringify({rail:key.split('}-')[1]?.split(',')[0],
            expanded:Buffer.byteLength(JSON.stringify(value)),stored:Buffer.byteLength(body)}));
        }
      }

      // Recreate PR #13's outer wrapper around the same assembled rails. Next
      // ignores their existing entries on this cold outer fill.
      const nested = unstable_cache(fetchHomepageData, ['replay-pr13-outer']);
      const baselineStarted = performance.now();
      expect(await request(nested)).toEqual(cold.data);
      const nestedMs = performance.now() - baselineStarted;
      expect(state.reads - coldReads).toBe(coldReads);

      const beforeHit = state.reads;
      const hitStarted = performance.now();
      const hit = await request(() => withHomepageTimings(async (header) => ({
        result: await loadHomepageDataWithStatus(), timing: header(),
      })));
      const warmRailsMs = performance.now() - hitStarted;
      expect(hit.result).toEqual(cold);
      expect(hit.timing).toContain('rail_hero;dur=');
      expect(hit.timing).not.toContain('refresh_hero');
      expect(state.reads).toBe(beforeHit + 1);

      const beforeBurst = state.reads;
      const burst = await Promise.all(Array.from({ length: 8 }, () => request(loadHomepageDataWithStatus)));
      expect(burst).toEqual(Array.from({ length: 8 }, () => cold));
      expect(state.reads - beforeBurst).toBe(1);

      // Expire only the small membership queries. The live hero validation
      // must still run, but unchanged candidates should skip all card reads.
      const expireMemberships = () => {
        const keys = [...entries.keys()].filter(key =>
          key.includes('membership-v2') || key.includes('homepage-evergreen-revision-v1'));
        expect(keys).toHaveLength(4);
        for (const key of keys) entries.delete(key);
      };
      const countVersions = (rail: string) => [...entries.keys()].filter(key => key.includes(rail)).length;
      expect(countVersions('homepage-top-v8')).toBe(1);
      expect(countVersions('homepage-recommendations-v10')).toBe(1);
      expireMemberships();
      const beforeRefresh = state.reads;
      expect(await request(loadHomepageDataWithStatus)).toEqual(cold);
      expect(state.reads - beforeRefresh).toBe(5);

      const original = state.rows;
      state.rows = original.map((row, i) => i ? row : { ...row, updated_at: '2026-12-02T00:00:00Z' });
      expireMemberships();
      const beforeChange = state.reads;
      await request(loadHomepageDataWithStatus);
      expect(state.reads - beforeChange).toBeGreaterThan(5);
      expect(countVersions('homepage-top-v8')).toBe(2);
      expect(countVersions('homepage-recommendations-v10')).toBe(2);

      state.rows = original.map((row, i) => i ? row : { ...row, updated_at: null });
      expireMemberships();
      await request(loadHomepageDataWithStatus);
      expect(countVersions('homepage-top-v7')).toBe(1);
      expect(countVersions('homepage-recommendations-v9')).toBe(1);
      state.rows = original;
      expireMemberships();
      expect(await request(loadHomepageDataWithStatus)).toEqual(cold);
      const beforeHero = state.reads;

      const heroKey = Array.from(entries.keys()).find(key => key.includes('homepage-hero-v16'))!;
      expect(heroKey).toBe('function () { [native code] }-homepage-hero-v16,public-json-gz1-[]');
      const today = new Date().toISOString().slice(0, 10);
      expect(entries.has(`function () { [native code] }-homepage-established-trending-ids-v2-["${today}"]`)).toBe(true);
      entries.delete(heroKey);
      expect(await request(loadHomepageDataWithStatus)).toEqual(cold);
      const heroOnlyReads = state.reads - beforeHero;
      expect(heroOnlyReads).toBeGreaterThan(0);
      expect(heroOnlyReads).toBeLessThan(coldReads);

      const beforeStale = state.reads;
      entries.get(heroKey)!.isStale = true;
      const stale = await request(() => withHomepageTimings(async (header) => ({
        result: await loadHomepageDataWithStatus(), timing: header(),
      })));
      expect(stale.result).toEqual(cold);
      expect(stale.timing).toMatch(/refresh_hero;dur=[\d.]+;desc="in-flight"/);
      expect(state.reads - beforeStale).toBe(heroOnlyReads);
      expect(entries.get(heroKey)?.isStale).toBe(false);

      const [gone, withdrawn, adult, noArt, renamed] = cold.data.hero;
      state.heroSource = state.rows.filter(row => row.id !== gone.id).map(row => {
        if (row.id === withdrawn.id) return { ...row, release_status: 'withdrawn' };
        if (row.id === adult.id) return { ...row, is_adult: true };
        if (row.id === noArt.id) return { ...row, header_image: '' };
        if (row.id === renamed.id) return { ...row, slug: 'different-edition' };
        return row;
      });
      const fenced = await request(loadHomepageDataWithStatus);
      const denied = [gone, withdrawn, adult, noArt, renamed].map(({ id }) => id);
      expect(fenced.data.hero.every(({ id }) => !denied.includes(id))).toBe(true);
      expect(fenced.degraded).toBe(true);
      state.heroSource = [];
      expect((await request(loadHomepageDataWithStatus)).data.hero).toEqual([]);
      state.heroSource = undefined;

      const completeRows = state.rows;
      state.rows = completeRows.slice(0, 8);
      entries.delete(heroKey);
      const partial = await request(loadHomepageDataWithStatus);
      expect(partial.degraded).toBe(true);
      expect(partial.data.hero).toHaveLength(8);
      expect(entries.has(heroKey)).toBe(false);
      state.rows = completeRows;

      if (process.env.HOMEPAGE_REPLAY_REPORT === '1') {
        console.info(JSON.stringify({ coldReads, nestedReads: coldReads, warmRailReads: 1, heroOnlyReads,
          coldMs: Math.round(coldMs), nestedMs: Math.round(nestedMs), warmRailsMs: Math.round(warmRailsMs), peakReads: state.peak }));
      }

      expect(cold.data.deals).toEqual([]);
      expect(state.dealsReads).toBe(0);
      const { GET } = await import('@/app/api/gx/deals/snapshot/route');
      const unavailable = await GET();
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get('cache-control')).toContain('private, no-store');
      expect(unavailable.headers.get('cdn-cache-control')).toBe('private, no-store');
      expect(state.dealsReads).toBe(1);

      // Simulate a non-persisting backend. Concurrent readers still share
      // work, but subsequent requests consume the full source budget.
      entries.clear();
      const set=incrementalCache.set;
      incrementalCache.set=async()=>{};
      try {
        const before=state.reads;
        const visits=await Promise.all(Array.from({length:4},()=>request(loadHomepageDataWithStatus)));
        expect(visits.every(v=>!v.degraded)).toBe(true);
        expect(state.reads-before).toBe(coldReads);
        expect(entries.size).toBe(0);
        expect(await request(loadHomepageDataWithStatus)).toEqual(cold);
        expect(state.reads-before).toBe(2*coldReads);
      } finally { incrementalCache.set=set; }

      // All cold database work stalls. A shorter queued rail expires before
      // admission and active transports are cancelled without leaking slots.
      entries.clear();
      state.stall = true;
      const beforeStall = state.reads;
      const pressureStarted = performance.now();
      const pressure = await request(loadHomepageDataWithStatus);
      expect(performance.now() - pressureStarted).toBeLessThan(11_000);
      expect(pressure.degraded).toBe(true);
      expect(pressure.data.hero).toEqual([]);
      expect(state.reads - beforeStall).toBe(state.aborted);
      expect(state.active).toBe(0);
      expect(state.peak).toBeLessThanOrEqual(3);
      expect([...entries.keys()].some(key => key.includes('homepage-hero-v16'))).toBe(false);

      state.stall = false;
      expect(await request(loadHomepageDataWithStatus)).toEqual(cold);
    } finally {
      state.heroSource = undefined;
      vi.unstubAllEnvs();
    }
  }, 18_000);
});
