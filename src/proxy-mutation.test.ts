import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { expect, test, vi } from 'vitest';
import { consumeMutationLimit, proxyWithdrawal } from './lib/security/proxy-checks';
import { withdrawnCatalogueFallback } from './lib/catalogue-withdrawal-fallback';

test('only trusted writes consume a shared bucket and storage failures close access', async () => {
  const send = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', send);
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { middleware: proxy } = await import('./middleware');
    const origin = 'https://example.org';
    for (const path of ['/game/portal-2', '/developers/noeye-soft', '/api/search', '/explore']) {
      expect((await proxy(new NextRequest(origin + path))).status).toBe(200);
    }
    const post = (source: string) => proxy(new NextRequest(origin + '/api/reviews', {
      method: 'POST', headers: { origin: source, 'content-type': 'application/json', cookie: 'private=1' },
    }));
    expect((await post('https://other.example')).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect((await post(origin)).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);
    const reset_at = new Date(Date.now() + 60000).toISOString();
    send.mockResolvedValueOnce(Response.json([{ allowed: false, remaining: 0, reset_at }]));
    expect((await post(origin)).status).toBe(429);
    send.mockResolvedValueOnce(Response.json([{ allowed: true, remaining: 6, reset_at }]));
    expect((await post(origin)).headers.get('x-ratelimit-remaining')).toBe('6');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect((await post(origin)).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});

test('uses the same bucket and RPC with only service headers and an explicit timeout', async () => {
  const key = '127.0.0.1:/api/reviews/collection:POST';
  const reset_at = new Date(Date.now() + 60000).toISOString();
  const send = vi.fn<typeof fetch>(async () =>
    Response.json([{ allowed: true, remaining: 0, reset_at }]));
  const result = await consumeMutationLimit('https://example.invalid', 'fixture', 'secret', key, 20, 60, send);
  expect(result).toEqual({ allowed: true, remaining: 0, resetAt: Date.parse(reset_at) });
  const [target, options] = send.mock.calls[0];
  expect(String(target)).toBe('https://example.invalid/rest/v1/rpc/consume_api_rate_limit');
  expect(options).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error' });
  expect(options?.signal).toBeInstanceOf(AbortSignal);
  expect(Object.fromEntries(new Headers(options?.headers))).toEqual({ apikey: 'fixture', authorization: 'Bearer fixture', 'content-type': 'application/json' });
  expect(JSON.parse(String(options?.body))).toEqual({
    p_bucket: createHmac('sha256', 'secret').update(key).digest('hex'), p_limit: 20, p_window: 60,
  });
  for (const value of [[], null, [{}], [{ allowed: 'false', remaining: 0, reset_at }],
    [{ allowed: false, remaining: 1, reset_at }], [{ allowed: true, remaining: 7, reset_at: 'invalid' }]]) {
    await expect(consumeMutationLimit('https://example.invalid', 'fixture', 'secret', key, 20, 60,
      async () => Response.json(value))).rejects.toThrow();
  }
  await expect(consumeMutationLimit('http://example.invalid', 'fixture', 'secret', key, 20, 60, send)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  await consumeMutationLimit('https://example.invalid', 'sb_secret_fixture', 'secret', key, 20, 60, send);
  expect(Object.fromEntries(new Headers(send.mock.calls[1][1]?.headers))).toEqual({
    apikey: 'sb_secret_fixture', 'content-type': 'application/json',
  });
});

test('web and server withdrawal checks agree on malformed, normal and unrelated URLs', async () => {
  for (const path of ['/game/bad%', '/api/developers/a%2Fb', '/game/portal-2', '/api/games/portal-2/related', '/']) {
    expect((await proxyWithdrawal(path))?.status).toBe(withdrawnCatalogueFallback(path)?.status);
  }
});
