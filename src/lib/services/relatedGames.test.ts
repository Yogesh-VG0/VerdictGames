import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cache: new Map<string, unknown>(), calls: [] as string[], fail: "", missing: false,
  rows: [] as Array<Record<string, unknown>>,
  wait: undefined as undefined | ((signal: AbortSignal, column: string) => Promise<void>),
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
      let field = "";
      const builder = {
        select: () => builder, neq: (column: string, id: string) => {
          if (column === "id") mocks.calls.push("exclude:" + id);
          return builder;
        },
        not: () => builder, order: () => builder,
        eq: (column: string, value: string) => { field = column; matches = row => row[column] === value; return builder; },
        contains: (column: string, [value]: string[]) => {
          field = column;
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
          await mocks.wait?.(signal, field);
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
import { boundedHomepageRead } from "./homepage-budget";
import * as mappers from "@/lib/db/mappers";
import { savedSimilar, getRelatedGamesForGame, precomputeRelatedGames, precomputeRelatedRankings } from "./relatedGames";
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
  it("finishes a slow tag inside the shared deadline with no extra queries or partial rankings", async () => {
    const timer = vi.spyOn(AbortSignal, "timeout");
    const fields: string[] = [];
    let active = 0;
    let peak = 0;
    mocks.wait = async (signal, column) => {
      fields.push(column);
      peak = Math.max(peak, ++active);
      try {
        if (column === "tags" && fields.filter(x => x === "tags").length === 1) {
          await new Promise(resolve => setTimeout(resolve, 2350));
          signal.throwIfAborted();
        }
      } finally { active--; }
    };
    try {
      const result = await boundedHomepageRead(4000, () => getRelatedGamesForGame(game, 4));
      expect(result).toHaveLength(4);
      expect(new Set(result.map(g => g.id)).size).toBe(4);
      expect(fields[2]).toBe("tags");
      expect(peak).toBeLessThanOrEqual(2);
      expect(fields).toHaveLength(7);
      expect(timer.mock.calls.filter(([ms]) => ms === 3500)).toHaveLength(3);
      expect(timer.mock.calls.filter(([ms]) => ms === 2200)).toHaveLength(4);
    } finally {
      mocks.wait = undefined;
      timer.mockRestore();
    }
  });

  it("cancels slow tags without publishing a partial ranking when the final caller leaves", async () => {
    const caller = new AbortController();
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(caller.signal);
    const pending: AbortSignal[] = [];
    mocks.wait = async (signal, column) => {
      if (column !== "tags") return;
      pending.push(signal);
      await new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        caller.abort(new DOMException("deadline", "TimeoutError"));
      });
    };
    try {
      await expect(boundedHomepageRead(100, () => getRelatedGamesForGame(game, 4)))
        .rejects.toMatchObject({ name: "TimeoutError" });
      await new Promise(resolve => setImmediate(resolve));
      expect(pending).toHaveLength(1);
      expect(pending[0].aborted).toBe(true);
      expect(mocks.cache.size).toBe(0);
    } finally {
      timer.mockRestore();
      mocks.wait = undefined;
    }
  });

  it("keeps shared candidate work alive for a later caller with time remaining", async () => {
    let release!: () => void;
    const block = new Promise<void>(resolve => { release = resolve; });
    const signals: AbortSignal[] = [];
    const leader = new AbortController();
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(leader.signal);
    mocks.wait = async signal => {
      signals.push(signal);
      if (signals.length === 2) leader.abort(new DOMException("deadline", "TimeoutError"));
      await block;
      signal.throwIfAborted();
    };
    try {
      const first = boundedHomepageRead(40, () => getRelatedGamesForGame(game, 4));
      const second = boundedHomepageRead(1500, () => getRelatedGamesForGame(game, 4));
      await expect(first).rejects.toMatchObject({ name: "TimeoutError" });
      expect(signals).toHaveLength(2);
      expect(signals.every(signal => !signal.aborted)).toBe(true);
      release();
      await expect(second).resolves.toHaveLength(4);
      expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(7);
    } finally {
      timer.mockRestore();
      mocks.wait = undefined;
      release();
    }
  });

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

  it("stores only the reachable pool when quality satisfies every limit", async () => {
    mocks.rows = [
      row("fallback", "Fallback", false),
      ...Array.from({ length: 12 }, (_, i) => row("quality-" + i, "Qualified " + i, true)),
    ];
    const full = await getRelatedGamesForGame(game, 12);
    expect(full).toHaveLength(12);
    expect(full.some(card => card.id === "fallback")).toBe(false);
    expect(mocks.cache.size).toBe(1);
    const cached = [...mocks.cache.values()][0] as Parameters<typeof decodePublic>[0];
    expect(decodePublic(cached)).toMatchObject({ all: [], quality: expect.any(Array) });
    for (let limit = 1; limit <= 13; limit++) {
      const selected = await getRelatedGamesForGame(game, limit);
      expect(selected.map(card => card.id)).toEqual(full.slice(0, limit).map(card => card.id));
    }
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(7);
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

  it("uses player capacity for scoring without a separate lookup when genre is known", async () => {
    const target = { ...game, genres: ["Adventure"], tags: ["2 players"], developer: "", franchise: undefined };
    mocks.rows = [
      row("a", "Other Adventure", true),
      row("b", "Shared Capacity", true, { tags: ["2 players"] }),
      row("c", "Unrelated Racer", true, { genres: ["Racing"], tags: ["2 players"] }),
    ];
    expect((await getRelatedGamesForGame(target)).map(x => x.id)).toEqual(["b", "a"]);
    expect(mocks.calls.filter(x => x === "candidate")).toHaveLength(1);
    expect((await getRelatedGamesForGame({ ...target, genres: [] })).map(x => x.id)).toContain("c");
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

it('hydrates a saved list once, rechecking safety, availability and release',async()=>{
  const read=vi.fn().mockResolvedValue({data:{cards:[
    row('one','Released',true,{is_adult:false}),row('two','Hidden',true,{is_adult:true}),
    row('three','Preview',true,{is_adult:false,is_provisional:true}),
    row('four','Future',true,{is_adult:false,release_date:'2040-01-01'}),
    row('five','Cancelled',true,{is_adult:false,release_status:'cancelled'}),
    row('six','Bad path',true,{is_adult:false,slug:'bad%2fslug'}),
  ]}});
  const query={select:()=>query,eq:()=>query,abortSignal:()=>query,maybeSingle:read};
  const server=await import('@/lib/supabase/server');
  const spy=vi.spyOn(server,'getServerSupabase').mockReturnValue({from:()=>query} as unknown as ReturnType<typeof server.getServerSupabase>);
  try{
    expect((await savedSimilar(game))?.map(x=>x.id)).toEqual(['one']);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({data:null,error:new Error('unavailable')});
    expect(await savedSimilar(game)).toBeUndefined();
  }finally{spy.mockRestore();}
});
