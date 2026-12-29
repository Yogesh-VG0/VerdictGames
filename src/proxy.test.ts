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

test('only API routes run the rate limiter, including nested writes', async () => {
  const { unstable_doesMiddlewareMatch: matches } = await import('next/experimental/testing/server');
  const { config } = await import('./middleware');
  for (const url of ['/', '/search', '/compare', '/library', '/apiary', '/sitemap.xml',
    '/game/example?_rsc=1', '/developers/example', '/_next/static/chunks/main.js'])
    expect(matches({ config, url }), url).toBe(false);
  for (const url of ['/api', '/api/auth/me', '/api/admin', '/api/games/example/reviews'])
    expect(matches({ config, url }), url).toBe(true);
});

test('API reads make no ledger requests and ignore obsolete history headers', async () => {
  const { middleware } = await import('./middleware');
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
  const response = await middleware(new NextRequest('https://www.verdict.games/api/games/example', {
    method:'HEAD', headers:{'x-verdict-history':crypto.randomUUID()},
  }));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(response.headers.has('x-verdict-history')).toBe(false);
  expect(spy).not.toHaveBeenCalled();
});
