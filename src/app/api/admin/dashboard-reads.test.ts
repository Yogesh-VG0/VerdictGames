import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import nextConfig from '../../../../next.config';
import { GET as readScheduler } from './scheduler-runs/route';
import { GET as readStats } from './stats/route';
import { GET as readUsers } from './users/route';

const fixture = vi.hoisted(() => ({
  authFailure: '',
  role: null as string | null,
  readError: '',
  rows: [] as Record<string, unknown>[],
  from: vi.fn(),
}));

vi.mock('@/lib/supabase/auth', () => ({
  MissingProfileError: class extends Error {},
  getCurrentUser: async (options?: { strict?: boolean }) => {
    if (fixture.authFailure) {
      if (!options?.strict) return null;
      if (fixture.authFailure === 'missing') {
        const { MissingProfileError } = await import('@/lib/supabase/auth');
        throw new MissingProfileError();
      }
      throw new Error('sensitive upstream detail');
    }
    return fixture.role ? { role: fixture.role } : null;
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  getServerSupabase: () => ({ from: fixture.from }),
}));

describe('admin dashboard reads', () => {
  beforeEach(() => {
    fixture.authFailure = '';
    fixture.role = 'admin';
    fixture.readError = '';
    fixture.rows = [];
    fixture.from.mockReset().mockImplementation((table: string) => {
      const query = {
        select: () => query,
        gte: () => query,
        eq: () => query,
        order: () => query,
        range: () => query,
        limit: () => query,
        then: (resolve: (result: unknown) => void) => resolve({
          count: { games: 8356, reviews: 2, profiles: 16, lists: 0, user_games: 1 }[table],
          data: fixture.rows,
          error: table === fixture.readError ? { message: 'internal read failure' } : null,
        }),
      };
      return query;
    });
  });

  it.each(['/api/admin/users', '/api/admin/games/example'])('sets private cache headers for %s', async (path) => {
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `https://www.verdict.games${path}` });
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    expect(response.headers.get('cdn-cache-control')).toBe('private, no-store');
    expect(response.headers.get('vercel-cdn-cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
  });

  it.each([[null, 401], ['user', 403]] as const)(
    'denies role %s before any route queries the database',
    async (role, status) => {
      fixture.role = role;
      const request = new NextRequest('http://localhost/api/admin/scheduler-runs');
      const usersRequest = new NextRequest('http://localhost/api/admin/users');
      for (const response of [await readStats(), await readScheduler(request), await readUsers(usersRequest)]) {
        expect(response.status).toBe(status);
        expect(response.headers.get('cache-control')).toContain('private, no-store');
        expect(response.headers.get('vary')).toBe('Cookie');
      }
      expect(fixture.from).not.toHaveBeenCalled();
    },
  );

  it.each([['missing', 403], ['outage', 503]] as const)(
    'keeps %s role lookup private and stops before any dashboard query',
    async (failure, status) => {
      fixture.authFailure = failure;
      const response = await readStats();
      expect(response.status).toBe(status);
      expect(response.headers.get('retry-after')).toBe(status === 503 ? '30' : null);
      expect(response.headers.get('cache-control')).toContain('private, no-store');
      expect(response.headers.get('cdn-cache-control')).toBe('private, no-store');
      expect(response.headers.get('vercel-cdn-cache-control')).toBe('private, no-store');
      expect(await response.text()).not.toContain('sensitive upstream detail');
      expect(fixture.from).not.toHaveBeenCalled();
    },
  );

  it('returns exact counts and keeps failures private', async () => {
    const response = await readStats();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    expect((await response.json()).data).toEqual({ totalGames: 8356, totalReviews: 2, totalUsers: 16 });

    fixture.readError = 'profiles';
    const failed = await readStats();
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toContain('private, no-store');
    expect(await failed.json()).toEqual({ success: false, error: 'Dashboard counts are unavailable.' });
  });

  it('projects stale and deferred runs through a read-only interface', async () => {
    const now = Date.now();
    fixture.rows = [
      { job_name: 're-enrich', status: 'running', started_at: new Date(now - 60_000).toISOString() },
      { job_name: 're-enrich', status: 'running', started_at: new Date(now - 10_800_000).toISOString(), finished_at: null },
      { job_name: 're-enrich', status: 'error', started_at: new Date(now - 14_400_000).toISOString(), metadata: { outcome: 'deferred' } },
    ];
    const response = await readScheduler(new NextRequest('http://localhost/api/admin/scheduler-runs'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    const { data } = await response.json();
    expect(data.runs.map((row: { status: string }) => row.status)).toEqual(['running', 'stale', 'deferred']);
    expect(data.summary['re-enrich']).toMatchObject({ running: 1, stale: 1, deferred: 1, error: 0 });
    expect(fixture.rows[1]).toMatchObject({ status: 'running', finished_at: null });
    expect(fixture.from.mock.calls).toEqual([['scheduler_runs'], ['scheduler_runs']]);
  });

  it('preserves real zero and positive counts for a successful user read', async () => {
    fixture.rows = [{ id: 'profile-id', username: 'fixture', role: 'user' }];
    const response = await readUsers(new NextRequest('http://localhost/api/admin/users'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      users: [{ username: 'fixture', reviewCount: 2, listCount: 0, libraryCount: 1 }],
      total: 16,
    });
  });

  it.each(['profiles', 'reviews', 'lists', 'user_games'])(
    'reports an unavailable dashboard when %s cannot be read',
    async (table) => {
      fixture.rows = [{ id: 'profile-id' }];
      fixture.readError = table;
      const response = await readUsers(new NextRequest('http://localhost/api/admin/users'));
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toContain('private, no-store');
      expect(await response.json()).toEqual({ success: false, error: 'User profiles are temporarily unavailable.' });
    },
  );
});
