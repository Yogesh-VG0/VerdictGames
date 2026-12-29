import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as editorial } from './editorial-reviews/route';
import { GET as player } from './reviews/route';
import { GET as profileReviews } from './profile/[username]/reviews/route';
import { GET as profile } from './profile/[username]/route';

vi.mock('@/lib/catalogue-identity.mjs', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/catalogue-identity.mjs')>();
  const { createHash } = await import('node:crypto');
  const blocked = createHash('sha256').update('/game/former-fixture').digest('hex');
  return { ...real, isWithdrawn: (hash: string) => hash === blocked || real.isWithdrawn(hash) };
});

const fixture = vi.hoisted(() => {
  const rows = ['current-fixture', 'FORMER-fixture', 'invalid%2fslug', null].map((slug, id) => {
    const game = slug && { slug, title: slug };
    return { id, game, games: game };
  });
  const client = { from: (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'range', 'limit', 'abortSignal']) chain[method] = () => chain;
    chain.maybeSingle = async () => ({ data: { id: 'fixture-user' } });
    chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, count: fixture.total, error: fixture.failure === table ? "internal detail" : null });
    return chain;
  } };
  return { client, failure: "", total: rows.length, votes: vi.fn(async () => ({})) };
});
vi.mock('@/lib/supabase/public', () => ({ getPublicSupabase: () => fixture.client, hasPublicSupabaseEnv: () => true }));
vi.mock('@/lib/supabase/server', () => ({ getServerSupabase: () => fixture.client }));
vi.mock('@/lib/supabase/auth', () => ({ getAuthSupabase: async () => fixture.client, getCurrentUser: async () => null }));
vi.mock('@/lib/db/mappers', () => ({ mapReviewRow: (r: unknown) => r, mapProfileRow: () => ({}) }));
vi.mock('@/lib/reviewVotes', () => ({
  attachReviewVoteFields: (r: unknown) => r, getReviewVoteAggregates: fixture.votes, getUserReviewVotes: fixture.votes,
}));

afterEach(() => { fixture.failure = ""; fixture.total = 4; vi.unstubAllEnvs(); vi.clearAllMocks(); });

it('filters unavailable joined games before exposing editorial, player or profile entries and vote IDs', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
  const req = new NextRequest('http://localhost/api/reviews');
  const ctx = { params: Promise.resolve({ username: 'fixture' }) };
  const responses = await Promise.all([editorial(req), player(req), profileReviews(req, ctx), profile(req, ctx)]);
  const [ed, community, own, activity] = await Promise.all(responses.map(async res => {
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(JSON.stringify(data)).not.toMatch(/former-fixture|invalid%2f/i);
    return data;
  }));
  expect(ed.reviews).toHaveLength(1);
  expect(ed.total).toBe(1);
  expect(community.items).toHaveLength(1);
  expect(community.total).toBe(1);
  expect(own).toHaveLength(1);
  expect(activity.recentActivity.map((x: { gameSlug: string }) => x.gameSlug)).toEqual(['current-fixture', 'current-fixture']);
  expect(fixture.votes).toHaveBeenCalledTimes(4);
  for (const args of fixture.votes.mock.calls) expect(Array.from(args).at(1)).toEqual([0]);
});

it('preserves navigation to later database pages when a stale join appears on page one', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
  const req = new NextRequest('http://localhost/api/reviews');
  fixture.total = 21;
  expect((await (await editorial(req)).json()).data.total).toBe(21);
  fixture.total = 13;
  expect((await (await player(req)).json()).data).toMatchObject({ total: 13, hasMore: true });
});

it.each(['lists', 'follows', 'reviews', 'user_games'])('does not disguise failed %s reads as an empty profile', async table => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
  fixture.failure = table;
  const result = await profile(new NextRequest('http://localhost/api/profile/fixture'), {
    params: Promise.resolve({ username: 'fixture' }),
  });
  expect(result.status).toBe(503);
  expect(await result.text()).not.toMatch(/internal detail|recentActivity/);
});

it('reserves profile 404 for missing or invalid identities', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  const request = new NextRequest('http://localhost/api/profile/fixture');
  const read = (username: string) => profile(request, { params: Promise.resolve({ username }) });
  expect((await read('invalid!')).status).toBe(404);
  expect((await read('fixture')).status).toBe(503);
});
