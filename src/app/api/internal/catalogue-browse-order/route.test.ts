import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/lib/services/search', () => ({ readPublicationBrowseOrder: mocks.read }));
vi.mock('@/lib/supabase/public', () => ({ hasPublicSupabaseEnv: () => true }));

import { GET } from './route';

const key = 'a'.repeat(64);
const origin = 'https://www.verdict.games';
const order = { sort: 'newest', ids: ['2a8e976b-2a2e-428a-8e48-a2dc9dc1e4f9'], totalIsExact: true, observedAt: 1 };
function request(query: string, site = origin, headers: Record<string, string> = { Authorization: `Bearer ${key}` }) {
  return new NextRequest(`${site}/api/internal/catalogue-browse-order?${query}`, { headers });
}

describe('hosted Browse order source', () => {
  beforeEach(() => {
    vi.stubEnv('VERDICT_EDGE_BROWSE_KEY', key);
    mocks.read.mockReset().mockResolvedValue(order);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('exposes an uncacheable bounded order only to the authenticated hosted caller', async () => {
    expect((await GET(request('sort=newest', origin, {}))).status).toBe(404);
    expect((await GET(request('sort=newest', 'https://direct.example'))).status).toBe(404);
    expect((await GET(request('sort=newest', origin, { Authorization: `Bearer ${key}`, Origin: origin }))).status).toBe(404);
    expect((await GET(request('sort=top-rated&page=2'))).status).toBe(400);
    expect((await GET(request('sort=trending'))).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
    const response = await GET(request('sort=newest'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ success: true, data: order });
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith('newest');
  });
});
