import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(['https://example.invalid', 'https://example.invalid/base/'])(
  'keeps public table and RPC requests anonymous at %s',
  async (base) => {
    const key = 'anonymous.fixture.key';
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', base);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', key);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unused');
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return Response.json([]);
    });
    const { getPublicSupabase } = await import('./public');
    const client = getPublicSupabase();
    expect(client).toBe(getPublicSupabase());
    expect(client).not.toHaveProperty('auth');
    const controller = new AbortController();
    await client.from('games').select('id').abortSignal(controller.signal);
    await client.rpc('read_certified_sitemap', {});
    const rest = base.replace(/\/$/, '') + '/rest/v1/';
    expect(requests.map(r => [r.method, r.url])).toEqual([
      ['GET', rest + 'games?select=id'],
      ['POST', rest + 'rpc/read_certified_sitemap'],
    ]);
    for (const request of requests) {
      expect(request.headers.get('apikey')).toBe(key);
      expect(request.headers.get('authorization')).toBe('Bearer ' + key);
      expect(request.headers.has('cookie')).toBe(false);
    }
    expect(requests[0].headers.get('accept-profile')).toBe('public');
    expect(requests[1].headers.get('content-profile')).toBe('public');
    controller.abort();
    expect(requests[0].signal.aborted).toBe(true);
    expect(requests[1].signal.aborted).toBe(false);
  },
);

it('never substitutes a privileged key for missing public configuration', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unused');
  const { getPublicSupabase } = await import('./public');
  expect(getPublicSupabase).toThrow(/Missing NEXT_PUBLIC/);
});
