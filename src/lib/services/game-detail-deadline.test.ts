import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { readActivity } = vi.hoisted(() => ({ readActivity: vi.fn() }));
vi.mock('./homepage', () => ({ HOMEPAGE_REVALIDATE_SECONDS: 300, readSharedActivityCandidates: readActivity }));

const require = createRequire(import.meta.url);
require('next/dist/server/node-environment');
const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external');
let getDetail: typeof import('@/app/api/games/[slug]/route').GET;
let NextRequest: typeof import('next/server').NextRequest;

const [fixture] = JSON.parse(readFileSync(new URL('../../../scripts/fixtures/public-games.json', import.meta.url), 'utf8'));
const game = { ...fixture, id: 'c241eb7d-a5d5-4f7b-bd61-07c9123aea94',
  current_players: 20, trending: false, is_trending_manual: false, momentum: 0 };
const start = Date.UTC(2026, 10, 24);
const fixtureOrigin = 'http://127.0.0.1:1';
const entries = new Map<string, { value: unknown; isStale: boolean; storedAt: number }>();
const incrementalCache = {
  generateSimpleCacheKey: async (key: string) => key,
  get: async (key: string, options: { revalidate?: number }) => {
    const entry = entries.get(key);
    if (!entry) return null;
    const age = Date.now() - entry.storedAt;
    if (options?.revalidate !== undefined && age > options.revalidate * 1000) {
      return { ...entry, isStale: true };
    }
    return entry;
  },
  set: async (key: string, value: unknown) => {
    entries.set(key, { value, isStale: false, storedAt: Date.now() });
  },
};

type Reply = { after: number; status?: number; rows?: unknown[] };

function useTransport(...replies: Reply[]) {
  const attempts: Array<{ started: number; ended?: number; retry: string | null }> = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    if (url.origin !== fixtureOrigin || headers.has('cookie')) {
      throw new Error('Unexpected origin or cookie in isolated public transport');
    }
    if (url.pathname === '/rest/v1/mobile_store_listings') return Promise.resolve(Response.json([]));
    if (url.pathname !== '/rest/v1/games' || url.searchParams.get('slug') !== 'eq.hades') {
      throw new Error('Unexpected lookup in isolated slug transport');
    }

    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected game lookup attempt');
    const attempt: typeof attempts[number] = {
      started: Date.now() - start,
      retry: headers.get('x-retry-count'),
    };
    attempts.push(attempt);
    const signal = init?.signal;
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        attempt.ended = Date.now() - start;
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        attempt.ended = Date.now() - start;
        resolve(Response.json(reply.status ? { message: 'Transient fixture failure' } : reply.rows ?? [game], { status: reply.status ?? 200 }));
      }, reply.after);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  return attempts;
}

async function request(slug = 'hades', cookie?: string) {
  const store: { route: string; incrementalCache: typeof incrementalCache; pendingRevalidates?: Record<string, Promise<unknown>> } = {
    route: '/api/games/[slug]',
    incrementalCache,
  };
  const req = new NextRequest(`http://localhost/api/games/${slug}`, { headers: cookie ? { cookie } : {} });
  const response: Response = await workAsyncStorage.run(store, () => getDetail(req, { params: Promise.resolve({ slug }) }));
  return { response, revalidations: Promise.all(Object.values(store.pendingRevalidates ?? {})) };
}

describe('game-detail slug deadline with the installed SDK and Next cache', () => {
  beforeAll(async () => {
    ({ NextRequest } = await import('next/server'));
    ({ GET: getDetail } = await import('@/app/api/games/[slug]/route'));
  });

  beforeEach(() => {
    entries.clear();
    readActivity.mockReset();
    vi.useFakeTimers({ now: start });
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', fixtureOrigin);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'isolated-public-fixture');
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('returns the same public game result for anonymous and cookie-bearing requests', async () => {
    const attempts = useTransport({ after: 4900 });
    const pending = request();
    await vi.advanceTimersByTimeAsync(4900);
    const { response, revalidations } = await pending;
    await revalidations;
    expect([...entries.keys()].some(key => key.endsWith('-game-detail-v6,hades,rawg:null,public-json-gz1-[]'))).toBe(true);
    const hit = await request('hades', 'fixture-session=ignored');
    expect(response.status).toBe(200);
    expect(hit.response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('s-maxage=3600, stale-while-revalidate=300');
    expect(hit.response.headers.get('cache-control')).toBe(response.headers.get('cache-control'));
    expect(hit.response.headers.get('x-verdict-resolved-via')).toBe('slug');
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: { slug: 'hades', title: 'Hades', coverImage: game.cover_image } });
    expect(await hit.response.json()).toEqual(body);
    expect(attempts).toEqual([{ started: 0, ended: 4900, retry: null }]);
  });

  it('shares one persisted row but checks API freshness before the quieter HTML window', async () => {
    const { loadGameDetail, GAME_DOCUMENT_REVALIDATE_SECONDS } = await import('./game-detail');
    const { revalidate } = await import('@/app/game/[slug]/page');
    expect(revalidate).toBe(6 * 3600);
    expect(revalidate).toBe(GAME_DOCUMENT_REVALIDATE_SECONDS);
    const readPage = () => workAsyncStorage.run({ route: '/game/[slug]', incrementalCache },
      () => loadGameDetail({ slug: 'hades', includePublishedFields: false }));
    const attempts = useTransport({after: 10}, {after: 10}, {after: 10});
    const first = readPage();
    await vi.advanceTimersByTimeAsync(10);
    expect((await first).status).toBe('ok');
    await vi.advanceTimersByTimeAsync(3600_001);
    expect((await readPage()).status).toBe('ok');
    expect(attempts).toHaveLength(1);
    const fresh = request();
    await vi.advanceTimersByTimeAsync(20);
    await (await fresh).revalidations;
    expect(attempts).toHaveLength(2);
    expect(entries.size).toBe(1);
    await vi.advanceTimersByTimeAsync(21600_001);
    const afterWindow = readPage();
    await vi.advanceTimersByTimeAsync(20);
    expect((await afterWindow).status).toBe('ok');
    expect(attempts).toHaveLength(3);
  });

  it('does not certify an expired document for another six hours after a failed row refresh', async () => {
    const { loadGameDetail } = await import('./game-detail');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const readPage = () => workAsyncStorage.run({ route: '/game/[slug]', incrementalCache },
      () => loadGameDetail({ slug: 'hades', includePublishedFields: false }));
    const attempts = useTransport({ after: 10 }, { after: 10, status: 400 }, { after: 10 });
    const first = readPage();
    await vi.advanceTimersByTimeAsync(10);
    expect((await first).status).toBe('ok');
    await vi.advanceTimersByTimeAsync(21600_001);
    const failed = readPage().then(() => false, () => true);
    await vi.advanceTimersByTimeAsync(20);
    expect(await failed).toBe(true);
    const recovered = readPage();
    await vi.advanceTimersByTimeAsync(20);
    expect((await recovered).status).toBe('ok');
    expect(attempts).toHaveLength(3);
  });

  it('leaves the optional uncached projection to the API when rendering an ISR page', async () => {
    const { default: render, generateMetadata } = await import('@/app/game/[slug]/page');
    const provider = 'https://fixture.index.workers.dev';
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    vi.stubEnv('VERDICT_EDGE_BROWSE_ORIGIN', provider);
    vi.stubEnv('VERDICT_EDGE_BROWSE_KEY', 'f'.repeat(64));
    useTransport({ after: 10 });
    const fixtureFetch = fetch;
    const projection = vi.fn<(request: string, init?: RequestInit) => Response>(() => Response.json(null, { status: 503 }));
    vi.stubGlobal('fetch', (input: string | URL | Request, options?: RequestInit) =>
      String(input).startsWith(provider) ? Promise.resolve(projection(String(input), options)) : fixtureFetch(input, options));

    const params = Promise.resolve({ slug: 'hades' });
    const store = { route: '/game/[slug]', incrementalCache };
    const page = workAsyncStorage.run(store, () => Promise.all([generateMetadata({ params }), render({ params })]));
    await vi.advanceTimersByTimeAsync(10);
    const [metadata, document] = await page;
    expect(metadata.alternates?.canonical).toBe('/game/hades');
    expect(document).toBeTruthy();
    expect(projection).not.toHaveBeenCalled();

    expect((await request()).response.status).toBe(200);
    expect(projection).toHaveBeenCalledOnce();
    expect(projection.mock.calls[0][1]?.cache).toBe('no-store');
  });

  it('returns the newer shared Steam observation for an active game with a short public cache', async () => {
    const attempts = useTransport({ after: 10, rows: [{ ...game, current_players: 2480 }] });
    const observedAt = new Date(start - 60_000).toISOString();
    readActivity.mockResolvedValue([{ ...game, current_players: 3000, players_updated_at: observedAt }]);
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const { response } = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('s-maxage=60');
    expect(await response.json()).toMatchObject({ success: true,
      data: { currentPlayers: 3000, playersUpdatedAt: observedAt } });
    expect(attempts).toHaveLength(1);
    expect(readActivity).toHaveBeenCalledOnce();
  });

  it('starts certified metadata and Steam activity reads concurrently after the same stored identity', async () => {
    const provider = 'https://fixture.index.workers.dev';
    vi.stubEnv('VERDICT_EDGE_INDEXED_LOOKUPS_ENABLED', 'true');
    vi.stubEnv('VERDICT_EDGE_PLAYER_ACTIVITY_ENABLED', 'true');
    vi.stubEnv('VERDICT_EDGE_BROWSE_ORIGIN', provider);
    vi.stubEnv('VERDICT_EDGE_BROWSE_KEY', 'f'.repeat(64));
    const attempts = useTransport({ after: 10, rows: [{ ...game, steam_app_id: 1145360 }] });
    const fixtureFetch = fetch;
    const pendingEdge = new Map<string, (response: Response) => void>();
    vi.stubGlobal('fetch', (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin !== provider) return fixtureFetch(input, options);
      return new Promise<Response>(resolve => pendingEdge.set(url.pathname, resolve));
    });

    const pending = request();
    await vi.waitFor(() => expect([...pendingEdge.keys()].sort()).toEqual(['/api/internal/activity', '/api/internal/compare']));
    expect(attempts).toHaveLength(1);
    for (const resolve of pendingEdge.values()) resolve(Response.json(null, { status: 503 }));
    const { response } = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { steamAppId: 1145360 } });
  });

  it('can recover from an early retryable response within five seconds', async () => {
    const attempts = useTransport({ after: 200, status: 503 }, { after: 200 });
    const pending = request();
    await vi.advanceTimersByTimeAsync(1400);
    expect((await pending).response.status).toBe(200);
    expect(attempts).toEqual([
      { started: 0, ended: 200, retry: null },
      { started: 1200, ended: 1400, retry: '1' },
    ]);
  });

  it('uses one database lookup for simultaneous cold requests for the same public record', async () => {
    const attempts = useTransport({ after: 25 });
    const pending = Promise.all([request(), request('hades', 'fixture-session=ignored')]);
    await vi.advanceTimersByTimeAsync(25);
    const [first, second] = await pending;
    await Promise.all([first.revalidations, second.revalidations]);
    expect(first.response.status).toBe(200);
    expect(await second.response.json()).toEqual(await first.response.json());
    expect(attempts).toHaveLength(1);
  });

  it('aborts one cold attempt after five seconds, leaves the cache empty, and permits a later success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const attempts = useTransport({ after: 60_000 }, { after: 10 });
    const pending = request();
    await vi.advanceTimersByTimeAsync(5000);
    const failed = await pending;
    await failed.revalidations;
    expect(failed.response.status).toBe(503);
    expect(failed.response.headers.get('cache-control')).toContain('no-store');
    expect(entries.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(attempts).toEqual([{ started: 0, ended: 5000, retry: null }]);

    const next = request();
    await vi.advanceTimersByTimeAsync(10);
    const recovered = await next;
    expect(recovered.response.status).toBe(200);
    await recovered.revalidations;
    expect(entries.size).toBe(1);
  });

  it('keeps the existing result on failed Next.js background revalidation', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const attempts = useTransport({ after: 10 }, { after: 60_000 });
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const initial = await pending;
    await initial.revalidations;
    expect(initial.response.status).toBe(200);
    const saved = [...entries.values()][0];
    expect(saved).toBeDefined();
    saved.isStale = true;

    const stale = await request();
    expect(stale.response.status).toBe(200);
    expect(await stale.response.json()).toEqual(await initial.response.json());
    await vi.advanceTimersByTimeAsync(5000);
    await stale.revalidations;
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('revalidating cache'), expect.objectContaining({
      message: expect.stringContaining('TimeoutError'),
    }));
    expect([...entries.values()]).toEqual([saved]);
    expect([...entries.values()][0]).toBe(saved);
    expect(attempts).toEqual([
      { started: 0, ended: 10, retry: null },
      { started: 10, ended: 5010, retry: null },
    ]);
  });

  it.each(['absent', 'published', 'preview', 'dropped-write'] as const)(
    'bounds the first document lifetime for %s without repeating its source read', async kind => {
      const { loadGameDetail } = await import('./game-detail');
      const { workUnitAsyncStorage } = require('next/dist/server/app-render/work-unit-async-storage.external');
      const render = { type: 'prerender-legacy', phase: 'render', revalidate: 21600, tags: null };
      const store = { route: '/game/[slug]', incrementalCache, pendingRevalidates: {} };
      vi.stubEnv('RAWG_API_KEY', kind === 'preview' ? 'isolated-preview' : '');
      if (kind === 'dropped-write') vi.spyOn(incrementalCache, 'set').mockResolvedValue(undefined);
      const attempts = useTransport({ after: 10, rows: kind === 'published' ? [game] : [] });
      if (kind === 'preview') {
        const database = fetch;
        vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
          if (url.origin !== 'https://api.rawg.io') return database(input, init);
          return Promise.resolve(Response.json(url.pathname === '/api/games/hades'
            ? { id: 73, slug: 'hades', name: 'Hades', platforms: [], genres: [], tags: [] }
            : { results: [], count: 0 }));
        });
      }
      const pending = workAsyncStorage.run(store, () => workUnitAsyncStorage.run(render,
        () => loadGameDetail({ slug: 'hades', includePublishedFields: false })));
      await vi.advanceTimersByTimeAsync(20);
      const result = await pending;
      await Promise.all(Object.values(store.pendingRevalidates));
      expect(attempts).toHaveLength(1);
      expect(result.status).toBe(kind === 'published' || kind === 'preview' ? 'ok' : 'not-found');
      expect(render.revalidate).toBe(kind === 'published' ? 21600 : kind === 'preview' ? 3600 : 60);
      if (kind === 'dropped-write') expect(entries.size).toBe(0);
    },
  );

  it('refreshes a cached miss after the source publishes the exact game', async () => {
    vi.stubEnv('RAWG_API_KEY', 'isolated-rawg-fixture');
    const attempts = useTransport({ after: 10, rows: [] }, { after: 10 });
    const database = fetch;
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.origin !== 'https://api.rawg.io') return database(input, init);
      return Promise.resolve(url.pathname === '/api/games/hades'
        ? Response.json({ detail: 'Not found.' }, { status: 404 })
        : Response.json({ results: [], count: 0 }));
    });

    const cold = request();
    await vi.advanceTimersByTimeAsync(10);
    const first = await cold;
    await first.revalidations;
    expect(first.response.status).toBe(404);
    expect((await request()).response.status).toBe(404);
    expect(attempts).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_010);
    const refresh = await request();
    expect(refresh.response.status).toBe(404);
    await vi.advanceTimersByTimeAsync(10);
    await refresh.revalidations;

    const published = await request();
    expect(published.response.status).toBe(200);
    expect(await published.response.json()).toMatchObject({ success: true, data: { id: game.id, slug: 'hades' } });
    expect(attempts).toHaveLength(2);
  });

  it('serves a private catalogue miss when previews are not configured', async () => {
    vi.stubEnv('RAWG_API_KEY', '');
    const attempts = useTransport({ after: 10, rows: [] });
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const { response } = await pending;
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    expect(attempts).toHaveLength(1);
  });

  it('keeps actual not-found responses private', async () => {
    const attempts = useTransport();
    const { response } = await request('invalid!');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(attempts).toEqual([]);
    expect(entries.size).toBe(0);
  });

  it('retains a valid game with missing optional collections', async () => {
    useTransport({ after: 10, rows: [{ ...game, genres: null, platforms: null, screenshots: null, pros: null, cons: null }] });
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const { response } = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { id: game.id, genres: [], platforms: [], screenshots: [], pros: [], cons: [] } });
  });

  it('does not use a provider fallback for a restricted game', async () => {
    useTransport({ after: 10, rows: [{ ...game, tags: ['Adult Only'] }] });
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const { response } = await pending;
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('fails an invalid authoritative identity without populating the cache', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useTransport({ after: 10, rows: [{ ...game, slug: 'unexpected' }] });
    const pending = request();
    await vi.advanceTimersByTimeAsync(10);
    const { response } = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(entries.size).toBe(0);
  });
});
