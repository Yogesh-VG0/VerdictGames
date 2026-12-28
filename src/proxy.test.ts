import { NextRequest } from 'next/server';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

test('unchanged request headers need no override and response keeps rate limits', async () => {
  const { middleware: proxy } = await import('./middleware');
  const req = new NextRequest('https://example.org/api/games/test', {
    headers: { cookie: 'session=fixture', authorization: 'Bearer fixture' },
  });
  const response = await proxy(req);
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(response.headers.get('x-ratelimit-remaining')).toBe('59');
  expect(response.headers.get('x-middleware-override-headers')).toBeNull();
  expect([...response.headers.keys()].some(name => name.startsWith('x-middleware-request-'))).toBe(false);
  expect(req.headers.get('cookie')).toBe('session=fixture');
  expect(req.headers.get('authorization')).toBe('Bearer fixture');
  const mutation = new NextRequest(req.url, { method: 'POST', headers: { origin: 'https://elsewhere.example' } });
  expect((await proxy(mutation)).status).toBe(403);
});

test('full stores keep live limits, recycle expired windows and move renewed entries to the back', async () => {
  const { middleware: proxy } = await import('./middleware');
  const now = vi.spyOn(Date, 'now').mockReturnValue(100000);
  const req = new NextRequest('https://example.org/api/auth/me');
  const read = (id: number) => {
    req.headers.set('x-forwarded-for', 'fixture-' + id);
    return proxy(req);
  };
  await read(0);
  await read(1);
  now.mockReturnValue(101000);
  for (let i = 2; i < 10000; i++) await read(i);
  for (let i = 0; i < 9; i++) await read(2);
  expect((await read(2)).status).toBe(429);
  expect((await read(10000)).status).toBe(429);
  now.mockReturnValue(160001);
  expect((await read(0)).headers.get('x-ratelimit-remaining')).toBe('9');
  expect((await read(10000)).status).toBe(200);
  expect((await read(10001)).status).toBe(429);
  expect((await read(2)).status).toBe(429);
  now.mockReturnValue(161001);
  expect((await read(10001)).status).toBe(200);
  expect((await read(0)).headers.get('x-ratelimit-remaining')).toBe('8');
});

test('only the exact robots path skips the catalogue proxy among these routes', async () => {
  const { unstable_doesMiddlewareMatch: matches } = await import('next/experimental/testing/server');
  const { config } = await import('./middleware');
  for (const url of ['/robots.txt', '/robots.txt?check=1']) {
    expect(matches({ config, url }), url).toBe(false);
  }
  for (const url of [
    '/manifest.json', '/manifest.json?v=2', '/robotsXtxt', '/robots.txt/child', '/manifest.json.bak', '/manifest.json/child',
    '/sitemap.xml', '/sitemap-community.xml', '/game/robots.txt', '/developers/manifest.json',
    '/game/portal-2?_rsc=test', '/api/games/portal-2', '/api/auth/me', '/api/admin', '/search', '/',
  ]) {
    expect(matches({ config, url }), url).toBe(true);
  }
});

test('catalogue client assets skip middleware while documents and data require admission', async () => {
  const { unstable_doesMiddlewareMatch: matches } = await import('next/experimental/testing/server');
  const { config } = await import('./middleware');
  const base = '/vg-catalogue/_next/static/';
  for (const path of ['chunks/abc-1.js?dpl=test', 'chunks/abc_2.css', 'media/ui.abc.woff2',
    'media/a.png', 'media/favicon.1.ico', 'a'.repeat(40) + '/_buildManifest.js']) {
    expect(matches({ config, url: base + path }), path).toBe(false);
  }
  for (const path of ['game/a.html', 'a.bin', 'page.rsc', 'chunks/private.json', 'chunks/a.js.map',
    'chunks/a.js/child', 'chunks/a.rsc', 'media/a.html', 'unknown/a.js', 'chunks/a.js.bin']) {
    expect(matches({ config, url: base + path }), path).toBe(true);
  }
});

test('history checks bind the revision and never substitute for the packaged pilot', async () => {
  const { middleware } = await import('./middleware');
  const { catalogueRevision } = await import('./lib/catalogue-revision.mjs');
  const id = crypto.randomUUID();
  const check = (extra = {}) => middleware(new NextRequest('https://example.org/game/portal-2', {
    method: 'HEAD', headers: { 'x-verdict-history': id, ...extra },
  }));
  const response = await check();
  expect(response.status).toBe(204);
  expect(response.headers.get('x-verdict-revision')).toBe(catalogueRevision);
  expect(response.headers.get('x-verdict-history')).toBe(id);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect((await check({ 'x-verdict-pilot-generation': 'a'.repeat(64) })).status).toBe(503);
  expect((await check({ 'x-verdict-history': 'invalid' })).status).toBe(400);
  vi.stubEnv('VERDICT_VISIBILITY_TRIAL', '1');
  try {
    expect((await check()).status).toBe(503);
  } finally {
    vi.unstubAllEnvs();
  }
});

test('origin rollback can request a guarded reload but never restore a package', async () => {
  const { middleware } = await import('./middleware');
  const id = crypto.randomUUID();
  const generation = 'b'.repeat(64);
  const check = (path: string, extra = {}) => middleware(new NextRequest('https://www.verdict.games' + path, {
    method: 'HEAD', headers: { 'x-verdict-history': id, 'x-verdict-pilot-generation': generation,
      cookie: 'session=changed', ...extra },
  }));
  for (const path of ['/game/example', '/developers/example', '/compare?g1=example']) {
    const response = await check(path);
    expect(response.status).toBe(409);
    expect(response.headers.get('x-verdict-history')).toBe(id);
    expect(response.headers.get('x-verdict-reload')).toBe(generation);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  }
  for (const path of ['/compare?g1=a&g1=b', '/game/example?q=1', '/admin', '/'])
    expect((await check(path)).status).toBe(503);
  for (const key of ['authorization', 'rsc', 'sec-fetch-site', 'x-verdict-pilot-generation'])
    expect((await check('/game/example', { [key]: 'invalid' })).status).toBe(503);
  vi.stubEnv('VERDICT_VISIBILITY_TRIAL', '1');
  vi.stubEnv('VERDICT_VISIBILITY_ACCESS', '');
  try {
    expect((await check('/compare?g1=example')).status).toBe(503);
  } finally {
    vi.unstubAllEnvs();
  }
});
