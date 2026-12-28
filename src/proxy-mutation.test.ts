import { NextRequest } from 'next/server';
import { expect, test, vi } from 'vitest';

test('loads the privileged rate limiter only for trusted mutations and fails closed', async () => {
  const load = vi.fn(() => ({ getServerSupabase: () => { throw new Error('unavailable'); } }));
  vi.doMock('@/lib/supabase/server', load);
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { proxy } = await import('./proxy');
    const origin = 'https://example.org';
    for (const path of ['/game/portal-2', '/developers/noeye-soft', '/api/search', '/explore']) {
      expect((await proxy(new NextRequest(origin + path))).status).toBe(200);
    }
    const post = (source: string) => proxy(new NextRequest(origin + '/api/reviews', {
      method: 'POST', headers: { origin: source, 'content-type': 'application/json' },
    }));
    expect((await post('https://other.example')).status).toBe(403);
    expect(load).not.toHaveBeenCalled();
    expect((await post(origin)).status).toBe(503);
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    vi.doUnmock('@/lib/supabase/server');
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});
