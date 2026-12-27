import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

const auth = vi.hoisted(() => ({ client: vi.fn(), user: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({
  getAuthSupabase: auth.client, getCurrentUser: auth.user,
}));

const slug = 'portal-2';
const observedAt = '2026-01-01T00:00:00Z';
const game = { id: 'example', slug, steam_app_id: 620, current_players: 0, players_updated_at: observedAt };
const origin = 'http://127.0.0.1:1';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-only');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function request(row: typeof game | null, privateView = false) {
  const requested = row?.slug ?? slug;
  const calls: URL[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push(url);
    if (url.origin !== origin) throw Error('Non-fixture origin');
    if (url.pathname === '/rest/v1/games') return Response.json(row ? [row] : []);
    if (url.pathname === '/rest/v1/reviews') return Response.json([], { headers: { 'Content-Range': '*/0' } });
    throw Error('Unexpected query');
  });
  if (privateView) {
    const { getPublicSupabase } = await import('@/lib/supabase/public');
    auth.client.mockResolvedValue(getPublicSupabase());
    auth.user.mockResolvedValue(null);
  }
  const req = new NextRequest(origin + '/api/games/' + requested + '/reviews' + (privateView ? '' : '?public=1'));
  const response = await GET(req, { params: Promise.resolve({slug: requested}) });
  expect(response.status).toBe(row ? 200 : 404);
  if (row) expect(response.headers.get('cache-control')).toContain('no-store');
  expect(calls.map(x => x.pathname)).toEqual(row ? ['/rest/v1/games','/rest/v1/reviews'] : ['/rest/v1/games']);
  expect(calls[0].searchParams.get('slug')).toBe('eq.' + requested);
  if (privateView) expect(calls[0].searchParams.get('select')).toBe('id');
  else expect(auth.client).not.toHaveBeenCalled();
  return (await response.json()).data?.observation;
}

it('reuses the anonymous game lookup and keeps a measured zero', async () => {
  expect(await request(game)).toEqual({id: game.id, slug, steamAppId: 620,
    currentPlayers: 0, playersUpdatedAt: observedAt});
});

it('keeps vote requests independent and stops at hidden games', async () => {
  expect(await request(null)).toBeUndefined();
  expect(await request(game, true)).toBeUndefined();
});

it('omits ambiguous listings and invalid samples', async () => {
  expect(await request({...game,slug:'aphelion',steam_app_id:1308630})).toBeUndefined();
  expect(await request({...game,current_players:-1})).toBeUndefined();
  expect(await request({...game,players_updated_at:'2999-01-01T00:00:00Z'})).toBeUndefined();
});
