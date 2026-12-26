import { beforeEach, expect, it, vi } from "vitest";
import { ingestGame } from "./ingest";

const fixture = vi.hoisted(() => ({
  game: { id: 42, name: "Orbit", slug: "orbit", stores: [] },
  existing: null as Record<string, unknown> | null,
  write: vi.fn(),
}));
vi.mock("../supabase/server", () => ({
  getServerSupabase: () => ({
    from: () => ({
      insert: fixture.write, upsert: fixture.write, update: fixture.write,
      select: () => {
        const read = {
          or: () => read,
          neq: () => read,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: () => ({ overrideTypes: async () => ({ data: fixture.existing, error: null }) }),
        };
        return read;
      },
    }),
  }),
}));
vi.mock("../external/rawg", () => ({
  searchRawg: async () => ({ results: [fixture.game] }),
  getRawgGame: async () => fixture.game,
  getRawgScreenshots: async () => [],
  getRawgStoreLinks: async () => [],
  extractPlayStoreUrl: () => null,
}));
vi.mock("../external/igdb", () => ({ isIgdbConfigured: () => false }));
vi.mock("../external/wikipedia", () => ({ findGameWikiSummary: async () => null }));
vi.mock("../external/howlongtobeat", () => ({ fetchHLTBData: async () => null }));

beforeEach(() => fixture.write.mockClear());

it.each([null, { id: "prior", slug: "orbit", rawg_id: 42, steam_total_count: 100 }])(
  "defers a missing observation before any game, source or freshness write for %j",
  async existing => {
    fixture.existing = existing;
    const result = await ingestGame({ query: "Orbit", forceRefresh: true });
    expect(result).toMatchObject({ success: false, gameId: null, alreadyExisted: Boolean(existing) });
    expect(result.message).toContain("Score evidence");
    expect(fixture.write).not.toHaveBeenCalled();
  },
);
