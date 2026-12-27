import { boundedHomepageRead } from "./homepage-budget";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gate: null as Promise<void> | null, withdrawn: '', cache: new Map<string, unknown>(), calls: [] as string[], fail: "", missing: false,
  rows: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/catalogue-withdrawal-fallback", () => ({
  withdrawnCatalogueFallback: (path: string) => path === mocks.withdrawn ? {} : null,
}));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => Promise<unknown>, keys: string[]) => async (...args: unknown[]) => {
    const key = JSON.stringify([keys, args]);
    if (mocks.cache.has(key)) return mocks.cache.get(key);
    const value = await fn(...args);
    mocks.cache.set(key, value);
    return value;
  },
}));
vi.mock("@/lib/supabase/public", () => ({
  hasPublicSupabaseEnv: () => !mocks.missing,
  getPublicSupabase: () => ({
    from: () => {
      let matches: (row: Record<string, unknown>) => boolean = () => true;
      let limit = Infinity;
      const builder = {
        select: (columns: string) => { expect(columns.split(",")).toContain("is_adult"); return builder; }, neq: (column: string, id: string) => {
          if (column === "id") mocks.calls.push("exclude:" + id);
          return builder;
        },
        not: () => builder, order: () => builder,
        eq: (column: string, value: string) => { matches = row => row[column] === value; return builder; },
        contains: (column: string, [value]: string[]) => {
          matches = row => Array.isArray(row[column]) && (row[column] as string[]).includes(value);
          return builder;
        },
        lte: (column: string, cutoff: string) => {
          const previous = matches;
          matches = row => previous(row) && typeof row[column] === "string" && row[column] <= cutoff;
          return builder;
        },
        limit: (count: number) => { limit = count; return builder; },
        abortSignal: async (signal: AbortSignal) => {
          if (mocks.gate) {
            await mocks.gate;
            signal.throwIfAborted();
          }
          mocks.calls.push("candidate");
          if (mocks.fail === "malformed") return { data: null, error: null };
          if (mocks.fail && mocks.calls.filter(x => x === "candidate").length === 2) {
            return { data: null, error: { code: mocks.fail } };
          }
          return { data: mocks.rows.filter(row => matches(row)).slice(0, limit), error: null };
        },
      };
      return builder;
    },
  }),
}));

import { decodePublic } from "./compact-public-cache";
import * as mappers from "@/lib/db/mappers";
import { getRelatedGamesForGame, precomputeRelatedGames, precomputeRelatedRankings } from "./relatedGames";
import type { GameRow } from "@/lib/supabase/types";
import { RelatedDependencyError, relatedDatabaseError, relatedFailureReason } from "./related-errors";

const game = {
  id: "00000000-0000-0000-0000-000000000001", slug: "target", title: "Target",
  genres: ["Adventure", "RPG"], tags: ["Story Rich", "Choices Matter", "Exploration"],
  platforms: ["PC" as const], developer: "Studio", publisher: "Publisher", franchise: "Series",
  releaseDate: "2020-01-01",
};

function row(id: string, label: string, quality: boolean, extra = {}) {
  return {
    id, slug: label.toLowerCase().replace(/ /g, "-"), title: label,
    cover_image: "https://media.rawg.io/media/games/example.jpg",
    header_image: "https://media.rawg.io/media/games/example.jpg",
    description: quality ? "A long enough real description for a quality result." : "Short",
    genres: ["Adventure"], tags: [], platforms: ["PC"], score: 70, confidence: 0.5,
    verdict_score: 70, developer: quality ? "Elsewhere" : "Studio", publisher: "Publisher",
    steam_total_count: quality ? 150 : 1,
    franchise: quality ? null : "Series", review_count: quality ? 150 : 1,
    release_date: "2020-01-01", release_status: "released",
    ...extra,
  };
}

beforeEach(() => {
  mocks.gate = null;
  mocks.withdrawn = "";
  mocks.cache.clear();
  mocks.calls.length = 0;
  mocks.fail = "";
  mocks.missing = false;
  mocks.rows = [
    ...Array.from({ length: 8 }, (_, i) => row("e" + i, "Eligible " + i, false)),
    ...Array.from({ length: 4 }, (_, i) => row("q" + i, "Quality " + i, true)),
    row("q-copy", "Quality 0", true, { review_count: 15 }),
    row("unsafe", "Outlier", true, { tags: ["Hentai"] }),
    row("future", "Future", true, { release_date: "2099-01-01" }),
    row("self", "Target", true),
  ];
});

describe("related-games candidate", () => {
  it("matches the default live result with the same public fixture and performs no database reads during precompute", async () => {
    const target = row(game.id, game.title, true, {
      slug: game.slug, genres: game.genres, tags: game.tags, platforms: game.platforms,
      developer: game.developer, publisher: game.publisher, franchise: game.franchise,
      release_date: game.releaseDate, is_provisional: false, updated_at: "2026-01-01T00:00:00.000Z",
    });
    const sorted = [...mocks.rows, target].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const snapshot = new Map(precomputeRelatedGames(sorted as unknown as GameRow[], Date.now()));
    expect(mocks.calls).toHaveLength(0);
    expect(snapshot.get(game.id)).toEqual((await getRelatedGamesForGame(game)).map(row => row.id));
  });
  it("maps a candidate once per snapshot while keeping each target's own ranking", () => {
    const rows = [
      row("a", "Survival Target", true, { tags: ["Survival", "Co-op"] }),
      row("b", "Story Target", true, { tags: ["Story Rich"] }),
      row("c", "Island", true, { tags: ["Survival", "Co-op"] }),
      row("d", "Mystery", true, { tags: ["Story Rich"] }),
    ] as unknown as GameRow[];
    const targets = new Set(["a", "b"]);
    const now = Date.parse("2026-12-26T12:00:00Z");
    const map = vi.spyOn(mappers, "mapGameRowAt");
    try {
      const first = new Map(precomputeRelatedRankings(rows, now, targets));
      expect(first.get("a")?.quality[0].id).toBe("c");
      expect(first.get("b")?.quality[0].id).toBe("d");
      expect(map).toHaveBeenCalledTimes(4);

      rows[2].title = "Updated Island";
      rows[2].tags = ["Story Rich"];
      const second = new Map(precomputeRelatedRankings(rows, now + 86400000, targets));
      expect(second.get("b")?.quality[0].title).toBe("Updated Island");
      expect(first.get("a")?.quality[0].title).toBe("Island");
      expect(map).toHaveBeenCalledTimes(8);
      expect(mocks.calls).toHaveLength(0);
    } finally {
      map.mockRestore();
    }
  });

  it("preserves the limit-dependent pools for every supported limit and does one round of queries", async () => {
    const alwaysEligible = [...Array.from({ length: 8 }, (_, i) => "e" + i),
      ...Array.from({ length: 4 }, (_, i) => "q" + i)];
    for (let limit = 1; limit <= 12; limit++) {
      const games = await getRelatedGamesForGame(game, limit);
      const pool = limit <= 4 ? alwaysEligible.slice(8) : alwaysEligible;
      expect(games.map(candidate => candidate.id), "limit " + limit).toEqual(pool.slice(0, limit));
    }
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(7);
    expect([...mocks.cache.keys()].filter(key => key.includes("related-games-v10"))).toHaveLength(1);
  });

  it.each([11, 12])("retains the live fallback only when reachable with %i quality cards", async count => {
    const quality = Array.from({ length: count }, (_, i) => row("quality-" + i, "Adventure " + i, true));
    mocks.rows = [row("studio", "Studio Adventure", false), ...quality];
    const result = await getRelatedGamesForGame(game, 100);
    expect(result).toHaveLength(12);
    expect(result.some(card => card.id === "studio")).toBe(count < 12);
    expect(await getRelatedGamesForGame(game, 11)).toEqual(result.filter(card => card.id !== "studio").slice(0, 11));
    const stored = decodePublic([...mocks.cache.values()][0] as Parameters<typeof decodePublic>[0]);
    expect(stored).toMatchObject({
      quality: expect.arrayContaining(quality.map(({ id }) => expect.objectContaining({ id }))),
      all: count < 12 ? expect.arrayContaining([expect.objectContaining({ id: "studio" })]) : [],
    });
    expect(mocks.calls.filter(call => call === "candidate")).toHaveLength(7);
  });

  it("ranks a shared genre and gameplay signals above an unrelated game from the same developer", async () => {
    mocks.rows = [
      row("studio", "Studio Racer", true, { developer: game.developer, genres: ["Racing"], tags: ["Co-op"] }),
      row("affinity", "Story Adventure", true, { tags: ["Story Rich", "Choices Matter"] }),
    ];
    expect((await getRelatedGamesForGame(game)).map(candidate => candidate.id)).toEqual(["affinity", "studio"]);
    expect(mocks.calls.filter(call => call === "candidate")).toHaveLength(7);
  });

  it("uses the existing query slots to favor shared survival gameplay over generic tags", async () => {
    const target = { ...game, tags: ["Fantasy", "Exploration", "Early Access", "Survival", "Crafting"] };
    mocks.rows = [
      row("broad", "Broad Adventure", true, { tags: ["Fantasy", "Exploration", "Early Access"] }),
      row("survival", "Survival Adventure", true, { tags: ["Survival", "Crafting"] }),
    ];
    expect((await getRelatedGamesForGame(target)).map(candidate => candidate.id)).toEqual(["survival", "broad"]);
    expect(mocks.calls.filter(call => call === "candidate")).toHaveLength(7);
  });

  it("learns a bounded genre window without retaining candidates or relaxing the release cutoff", async () => {
    const genres = ["Simulation"];
    const target = { ...game, genres, tags: [], developer: "", franchise: undefined };
    const set = (future: number) => {
      mocks.rows = Array.from({ length: 60 }, (_, i) => row("sim-" + i, "Sim " + i, true, {
        genres, release_date: i < future ? "2099-01-01" : "2020-01-01",
      }));
    };
    const lookup = async (id: string, calls: number) => {
      mocks.calls.length = 0;
      const games = await getRelatedGamesForGame({ ...target, id });
      expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(calls);
      expect(games.every(g => g.id !== id && g.releaseDate === "2020-01-01")).toBe(true);
      expect(games).toHaveLength(4);
    };
    set(3);
    await lookup("sim-4", 2);
    await lookup("sim-5", 1);
    set(45);
    await lookup("sim-6", 2);
    set(0);
    await lookup("sim-7", 1);
  });

  it("uses the exact released query when a full genre prefix is not sufficient", async () => {
    mocks.rows = Array.from({ length: 43 }, (_, i) => row("prefix-" + i, "Title " + i, true, {
      release_date: i < 41 ? "2099-01-01" : "2020-01-01",
    }));
    const onlyGenre = { ...game, genres: ["Adventure"], tags: [], developer: "", franchise: undefined };
    expect((await getRelatedGamesForGame(onlyGenre)).some(candidate => candidate.id === "prefix-41")).toBe(true);
    expect(mocks.calls.filter(call => call === "candidate")).toHaveLength(2);
  });

  it("does not cache a malformed success as an empty ranking", async () => {
    mocks.fail = "malformed";
    await expect(getRelatedGamesForGame(game)).rejects.toMatchObject({ reason: "database-unavailable" });
    expect(mocks.cache.size).toBe(0);
    mocks.fail = "";
    await expect(getRelatedGamesForGame(game, 4)).resolves.toHaveLength(4);
  });

  it("fails closed on a partially failed query group and does not cache it", async () => {
    mocks.fail = "57014";
    const attempts = await Promise.allSettled([getRelatedGamesForGame(game, 4), getRelatedGamesForGame(game, 5)]);
    expect(attempts).toEqual(Array.from({ length: 2 }, () => ({
      status: "rejected",
      reason: expect.objectContaining({ reason: "database-query-cancelled", selection: expect.stringMatching(/^(developer|genre)$/), elapsedMs: expect.any(Number) }),
    })));
    expect([...mocks.cache.keys()].some(key => key.includes("related-games-v10"))).toBe(false);
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(2);
    mocks.fail = "";
    await expect(getRelatedGamesForGame(game, 4)).resolves.toHaveLength(4);
  });

  it("coalesces one process's cold ranking reads across simultaneous limits", async () => {
    const lengths = Array.from({ length: 12 }, (_, index) => index + 1);
    const results = await Promise.all(lengths.map(limit => getRelatedGamesForGame(game, limit)));
    expect(results.map(result => result.length)).toEqual(lengths);
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(7);
  });

  it("refreshes rankings once observed inputs for a known target identity change", async () => {
    await expect(getRelatedGamesForGame(game, 4)).resolves.toHaveLength(4);
    mocks.rows = mocks.rows.filter(row => row.id !== "q0");
    const updated = await getRelatedGamesForGame({ ...game, publisher: "New Publisher" }, 4);
    expect(updated.map(row => row.id)).not.toContain("q0");
    expect([...mocks.cache.keys()].filter(key => key.includes("related-games-v10"))).toHaveLength(2);
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(14);
  });

  it("shares selection across targets while preserving target exclusion and the final ranked limit", async () => {
    mocks.rows = [...Array.from({ length: 24 }, (_, index) => row("same-" + index, "Title " + index, true, {
      description: "Short",
      cover_image: null,
    })), row("extra", "Extra title", true)];
    const first = { ...game, genres: ["Puzzle", "Adventure"], tags: [], developer: "", franchise: undefined, id: "same-0" };
    const second = { ...first, id: "same-1", slug: "second" };
    const rows = await Promise.all([getRelatedGamesForGame(first), getRelatedGamesForGame(second)]);
    expect(rows.map(group => group.map(candidate => candidate.id))).toEqual([["extra"], ["extra"]]);
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(2);
  });

  it("does not send synthetic previews to a UUID filter", async () => {
    await getRelatedGamesForGame({ ...game, id: "rawg-42", isPreview: true }, 5);
    expect(mocks.calls.some(x => x.startsWith("exclude:"))).toBe(false);
  });

  it("reports database unavailability without storing an empty result", async () => {
    mocks.missing = true;
    await expect(getRelatedGamesForGame(game)).rejects.toMatchObject({ reason: "database-unavailable" });
    expect(mocks.cache.size).toBe(0);
  });

  it("distinguishes stage deadlines, transport deadlines and provider errors", () => {
    const timeout = new DOMException("deadline", "TimeoutError");
    const clear = new AbortController().signal;
    expect(relatedFailureReason("game-resolution", timeout)).toBe("game-resolution-timeout");
    expect(relatedFailureReason("candidate-lookup", timeout)).toBe("candidate-lookup-timeout");
    expect(relatedFailureReason("game-resolution", new RelatedDependencyError("provider-failure"))).toBe("provider-failure");
    expect(relatedFailureReason("candidate-lookup", relatedDatabaseError({ code: "57014" }, clear))).toBe("database-query-cancelled");
    expect(relatedFailureReason("candidate-lookup", relatedDatabaseError({}, AbortSignal.abort(timeout)))).toBe("database-transport-timeout");
    expect(relatedFailureReason("candidate-lookup", relatedDatabaseError({ code: "PGRST000" }, clear))).toBe("database-unavailable");
    expect(relatedDatabaseError({}, clear, AbortSignal.abort(timeout))).toBe(timeout);
  });
});

it("filters flagged candidates and rechecks withdrawals on cached quality-only rankings", async () => {
  mocks.rows = [row("restricted", "Restricted", true, { is_adult: true, verdict_score: 99 }),
    ...Array.from({length: 12}, (_, i) => row("allowed-" + i, "Allowed " + i, true))];
  const first = await getRelatedGamesForGame(game, 12);
  expect(first).toHaveLength(12);
  expect(first.some(card => card.id === "restricted")).toBe(false);
  const reads = mocks.calls.length;
  mocks.withdrawn = "/game/" + first[0].slug;
  expect(await getRelatedGamesForGame(game, 12)).toEqual(first.slice(1));
  expect(mocks.calls).toHaveLength(reads);
});

it.each([false, true])("keeps a later ranking caller alive after the first expires (distinct target %s)", async distinct => {
  let release!: () => void;
  mocks.gate = new Promise<void>(resolve => { release = resolve; });
  const first = boundedHomepageRead(40, () => getRelatedGamesForGame(game, 4));
  const peer = distinct ? { ...game, id: "second", slug: "second" } : game;
  const second = boundedHomepageRead(1500, () => getRelatedGamesForGame(peer, 4));
  // Observe both promises before advancing the pending database response.
  const observed = Promise.allSettled([first, second]);
  try {
    await expect(first).rejects.toMatchObject({ name: "TimeoutError" });
  } finally {
    release();
  }
  const [, result] = await observed;
  expect(result.status).toBe("fulfilled");
  if (result.status === "fulfilled") expect(result.value).toHaveLength(4);
  expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(7);
});
