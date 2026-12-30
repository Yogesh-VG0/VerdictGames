import { afterEach, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { GET as comments } from "./[id]/comments/route";
import { POST as vote } from "./[id]/vote/route";
import { GET as follow } from "../follow/route";

const state = vi.hoisted(() => ({ from: vi.fn(), id: "11111111-1111-4111-8111-111111111111" }));
vi.mock("@/lib/supabase/auth", () => ({
  getAuthSupabase: () => ({ from: state.from }),
  getCurrentUser: () => ({ profileId: state.id }),
}));
vi.mock("@/lib/supabase/public", () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => ({ from: state.from }),
}));
vi.mock("@/lib/supabase/server", () => ({ getServerSupabase: () => ({ from: state.from }) }));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (path: string) => new NextRequest("https://local.invalid/" + path);
const post = () => new NextRequest("https://local.invalid/", {
  method: "POST", body: JSON.stringify({ gameId: "no", value: 1 }),
});
afterEach(() => { vi.unstubAllEnvs(); state.from.mockReset(); });

test("bad game, review, and profile IDs never reach the query", async () => {
  expect((await POST(post())).status).toBe(400);
  expect((await vote(post(), ctx("x"))).status).toBe(400);
  expect((await comments(request(""), ctx("x"))).status).toBe(400);
  const req = request("?target=x");
  req.headers.set("x-expected-profile-id", state.id);
  expect((await follow(req)).status).toBe(400);
  expect(state.from).not.toHaveBeenCalled();
});

test("a provider outage is not an empty feed", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://local.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture");
  state.from.mockImplementation(() => { throw new Error("down"); });
  const response = await GET(request(""));
  expect(response.status).toBe(503);
  expect((await response.json()).success).toBe(false);
});

test("a failed vote removal is reported", async () => {
  const single = vi.fn().mockResolvedValue({ error: { message: "down" } });
  const chain = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(), single,
    maybeSingle: () => ({ data: { id: state.id, value: 1 } }) };
  state.from.mockReturnValue(chain);
  expect((await vote(post(), ctx(state.id))).status).toBe(503);
  expect(single).toHaveBeenCalledOnce();
});

test("comment pagination requests one extra row for continuation", async () => {
  const range = vi.fn().mockResolvedValue({ data: [], error: null });
  state.from.mockReturnValue({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), range });
  const res = await comments(request("?offset=50"), ctx(state.id));
  expect(range).toHaveBeenCalledWith(50, 100);
  expect((await res.json()).data).toEqual({ items: [], hasMore: false });
});
