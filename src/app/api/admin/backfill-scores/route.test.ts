import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  games: [] as Array<Record<string, unknown>>,
  update: vi.fn(),
  apply: vi.fn(),
  predicates: [] as [string, unknown][],
}));

vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ error: null }) }));
vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: () => ({
    from: () => ({
      select: (_columns: string, options?: { head: boolean }) => {
        if (options?.head) return { is: async () => ({ count: 0 }) };
        return { order: () => ({ limit: async () => ({ data: mocks.games, error: null }) }) };
      },
      update: (fields: unknown) => {
        mocks.update(fields);
        const write = { eq(column: string, value: unknown) {
          if (column === "id") mocks.predicates = [];
          mocks.predicates.push([column, value]);
          return write;
        }, select: () => ({ maybeSingle: () => mocks.apply([...mocks.predicates]) }) };
        return write;
      },
    }),
  }),
}));

import { POST } from "./route";

it("skips mixed and obsolete Steam observations and counts only revision-matched writes", async () => {
  const baseline = { title: "Fixture", slug: "fixture", steam_app_id: 1234, score_source: "steam",
    steam_positive_count: 80, steam_total_count: 100, review_count: 100, user_score: 80,
    updated_at: "2026-12-07T10:00:00.000Z" };
  mocks.games = [
    { ...baseline, id: "mixed", review_count: 90 },
    { ...baseline, id: "legacy", slug: "lunistice", steam_app_id: 1327120 },
    { ...baseline, id: "manual", manual_score: 90 },
    { id: "absent", score_source: "rawg", review_count: 0 },
    { id: "stale-source", score_source: "igdb", rawg_rating: 4, review_count: 30 },
    { id: "unknown-sample", score_source: "igdb", igdb_rating: 80, review_count: 30 },
    { ...baseline, id: "concurrent" },
    { ...baseline, id: "current" },
  ];
  mocks.apply.mockImplementation(async predicates => ({
    data: predicates[0][1] === "current" ? { id: "current" } : null, error: null,
  }));
  const response = await POST(new Request("http://localhost/api/admin/backfill-scores?force=true"));
  const payload = await response.json();
  expect(payload).toMatchObject({ updated: 1, skipped: 7, errors: [] });
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(mocks.apply.mock.calls).toEqual([
    [[["id", "concurrent"], ["updated_at", baseline.updated_at]]],
    [[["id", "current"], ["updated_at", baseline.updated_at]]],
  ]);
});
