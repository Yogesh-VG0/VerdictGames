import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/games/[slug]/reviews/route";

vi.mock("@/lib/supabase/auth", async () => {
  const { getPublicSupabase } = await import("@/lib/supabase/public");
  return { getAuthSupabase: getPublicSupabase, getCurrentUser: async () => null };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  { publicOnly: true, embedded: [], absent: true },
  { publicOnly: true, embedded: [{ id: "internal" }], absent: undefined },
  { publicOnly: true, embedded: undefined, absent: undefined },
  { publicOnly: false, embedded: [], absent: undefined },
])("limits the editorial hint to confirmed public absence %#", async ({ publicOnly, embedded, absent }) => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test");
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    return Response.json(url.pathname.endsWith("/games") ? [{
      id: "game", slug: "portal-2", steam_app_id: 620, current_players: 0,
      players_updated_at: "2026-01-01T00:00:00Z", editorial_reviews: embedded,
    }] : [], { headers: { "content-range": "*/0" } });
  });
  const response = await GET(new NextRequest("https://test.invalid/api/games/portal-2/reviews" +
    (publicOnly ? "?public=1" : "")), { params: Promise.resolve({ slug: "portal-2" }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { data } = await response.json();
  expect(data.noPublishedEditorial).toBe(absent);
  expect(data.observation?.currentPlayers).toBe(publicOnly ? 0 : undefined);
  expect(JSON.stringify(data)).not.toContain("internal");
  expect(requests.map(url => url.pathname)).toEqual(["/rest/v1/games", "/rest/v1/reviews"]);
  const params = requests[0].searchParams;
  expect(params.get("editorial_reviews.is_published")).toBe(publicOnly ? "eq.true" : null);
  expect(params.get("editorial_reviews.limit")).toBe(publicOnly ? "1" : null);
  expect(params.get("reviews.limit")).toBe(publicOnly ? "1" : null);
  expect(params.get("select")).toBe(publicOnly
    ? "id,slug,steam_app_id,current_players,players_updated_at,editorial_reviews(id),reviews(id)" : "id");
});

it.each([
  { embedded: [], count: 1 },
  { embedded: [{ id: 'internal' }], count: 2 },
  { embedded: null, count: 2 },
  { embedded: {}, count: 2 },
])('skips the second public read only on confirmed empty reviews %#', async ({ embedded, count }) => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://test.invalid');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test');
  const requests: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    return Response.json(url.pathname.endsWith('/games') ? [{
      id: 'game', slug: 'portal-2', steam_app_id: 620, current_players: 0,
      players_updated_at: '2026-01-01T00:00:00Z', editorial_reviews: [], reviews: embedded,
    }] : [], { headers: { 'content-range': '*/1' } });
  });
  const response = await GET(new NextRequest('https://test.invalid/api/games/portal-2/reviews?public=1&page=2'), {
    params: Promise.resolve({ slug: 'portal-2' }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const { data } = await response.json();
  expect(data).toMatchObject({ items: [], page: 2, total: count - 1, hasMore: false,
    noPublishedEditorial: true, observation: { currentPlayers: 0 } });
  expect(data).not.toHaveProperty('reviews');
  expect(requests).toHaveLength(count);
});
