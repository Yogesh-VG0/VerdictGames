import { expect, it, vi } from "vitest";
import { ingestGameDirect, reEnrichBatch } from "../../../scripts/lib/ingest-pipeline.mjs";

const provider = vi.hoisted(() => ({ rawg: vi.fn() }));
vi.mock("../../../scripts/lib/rawg-client.mjs", () => ({ rawgFetchJson: provider.rawg, DEFAULT_ATTEMPTS: 3 }));

it.each([
  { label: "new unrated title", existing: [], ratings: {}, reason: "No measured score source" },
  { label: "lost Steam observation", existing: [{id:"old", slug:"saga", rawg_id:21, steam_total_count:45}],
    ratings: {rating:4, ratings_count:30}, reason: "No measured score source" },
  { label: "manual score", existing: [{id:"old", slug:"saga", rawg_id:21, manual_score:90}],
    ratings: {}, reason: "Manual score retained" },
  { label: "new revision during provider requests", existing: [{id:"old", slug:"saga", rawg_id:21, input_revision:"earlier"}],
    ratings: {rating:4, ratings_count:30}, reason: "Catalogue revision changed" },
])("makes no game or source writes for $label", async ({ existing, ratings, reason }) => {
  const game = {id:21, name:"Saga", slug:"saga", stores:[], ...ratings};
  provider.rawg.mockImplementation(async (endpoint: string) =>
    endpoint === "/games" ? {results:[game]} : endpoint === "/games/21" ? game : {results:[]});
  const reads: string[] = [];
  const sql = vi.fn((parts: TemplateStringsArray | string[]) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?").trim();
    reads.push(query);
    if (query.includes("LIMIT 2")) return existing;
    if (query.includes("AS write_revision")) return [{write_revision:"later"}];
    return [];
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ok:false}));
  try {
    const result = await ingestGameDirect(sql as never, "Saga", {forceRefresh:true});
    expect(result.success).toBe(false);
    expect(result.message).toContain(reason);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(q => q.startsWith("SELECT"))).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("rejects the resolved provider title before writing the game or its mappings", async () => {
  provider.rawg.mockImplementation(async (endpoint: string) => {
    if (endpoint === "/games") return { results: [{ id: 21, name: "Saga", slug: "saga" }] };
    if (endpoint === "/games/21") return { id: 21, name: "Saga Special Edition" };
    return { results: [] };
  });
  const sql = vi.fn().mockResolvedValue([]);
  const check = vi.fn(() => "unexpected edition");
  const result = await ingestGameDirect(sql as never, "Saga", { expectedSlug: "saga", rejectResolvedTitle: check });
  expect(check).toHaveBeenCalledWith("Saga Special Edition");
  expect(result).toMatchObject({ success: false, gameId: null, message: 'Rejected matched title "Saga Special Edition" (unexpected edition)' });
  expect(sql).toHaveBeenCalledTimes(1);
  expect(sql.mock.calls[0][0].join("")).toMatch(/^SELECT/);
});

it.each([
  [{ id: "existing", rawg_id: 22, slug: "saga" }],
  [{ id: "by-slug", slug: "saga" }, { id: "by-provider", rawg_id: 21 }],
].map(matches => ({ matches })))("refuses ambiguous RAWG ownership before reusing a slug", async ({ matches }) => {
  provider.rawg.mockResolvedValue({ results: [{ id: 21, name: "Saga", slug: "saga" }] });
  const sql = vi.fn().mockResolvedValue(matches);
  const result = await ingestGameDirect(sql as never, "Saga");
  expect(result).toMatchObject({ success: false, message: "Catalogue slug and RAWG identity conflict" });
  expect(sql).toHaveBeenCalledTimes(1);
  expect(sql.mock.calls[0][0].join("")).toContain("LIMIT 2");
});

it.each([
  ["https://store.steampowered.com/app/999/", "Steam association conflicts with the stored identity"],
  ["https://example.org/store.steampowered.com/app/123/", "RAWG did not confirm the expected Steam app"],
])("checks the exact Steam listing on untargeted refresh of %s", async (url, message) => {
  const game = { id: 21, name: "Saga", slug: "saga", stores: [{ store: { slug: "steam" }, url }] };
  provider.rawg.mockImplementation(async (endpoint: string) =>
    endpoint === "/games" ? { results: [game] } : endpoint === "/games/21" ? game : { results: [] });
  const sql = vi.fn().mockResolvedValue([{ id: "existing", rawg_id: 21, steam_app_id: 123, slug: "saga" }]);
  const result = await ingestGameDirect(sql as never, "Saga", {
    forceRefresh: true, expectedSteamAppId: url.includes("example.org") ? 123 : undefined,
  });
  expect(result).toMatchObject({ success: false, message });
  expect(sql).toHaveBeenCalledTimes(1);
});

it("stops a new listing from sharing another edition's Steam reviews", async () => {
  const game = { id: 21, name: "Saga", slug: "saga", stores: [
    { store: { slug: "steam" }, url: "https://store.steampowered.com/app/123/Saga/" },
  ] };
  provider.rawg.mockImplementation(async (endpoint: string) =>
    endpoint === "/games" ? { results: [game] } : endpoint === "/games/21" ? game : { results: [] });
  const sql = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ owner: true }]);
  const result = await ingestGameDirect(sql as never, "Saga");
  expect(result).toMatchObject({ success: false, message: "Steam app already belongs to another catalogue identity" });
  expect(sql).toHaveBeenCalledTimes(2);
  expect(sql.mock.calls[1][0].join("")).toContain("public.game_sources");
});

it("does not count an unrelated existing slug as a successful Steam discovery", async () => {
  provider.rawg.mockResolvedValue({ results: [{ id: 21, name: "Saga", slug: "saga" }] });
  const sql = vi.fn().mockResolvedValue([{ id: "existing", rawg_id: 21, steam_app_id: 123 }]);
  const result = await ingestGameDirect(sql as never, "Saga", { expectedSteamAppId: 999 });
  expect(result).toMatchObject({ success: false, message: "Existing catalogue entry does not confirm the expected Steam app" });
  expect(sql).toHaveBeenCalledTimes(1);
});

it("rejects disagreement between RAWG store details and listing links", async () => {
  const game = { id: 21, name: "Saga", stores: [{ store: { slug: "steam" }, url: "https://store.steampowered.com/app/123" }] };
  provider.rawg.mockImplementation(async (endpoint: string) => {
    if (endpoint === "/games/21/stores") return { results: [{ store_id: 1, url: "https://store.steampowered.com/app/999/" }] };
    return endpoint === "/games/21" ? game : { results: [] };
  });
  const sql = vi.fn().mockResolvedValue([]);
  const result = await ingestGameDirect(sql as never, "Saga", { expectedRawgId: 21 });
  expect(result).toMatchObject({ success: false, message: "Conflicting Steam store listings" });
  expect(sql).toHaveBeenCalledTimes(1);
});


it("reserves rotation capacity and reports selected ages without fetching locked games", async () => {
  const limits: number[] = [];
  const sql = vi.fn((parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.join('?');
    if (text.includes('WITH candidates AS MATERIALIZED')) {
      limits.push(Number(values.at(-1)));
      return [{id:'a', title:'Priority', last_enriched_at:null}];
    }
    if (text.includes('ORDER BY (needs_rawg')) limits.push(Number(values.at(-1)));
    if (text.includes('WITH due AS')) return [{id:'b', title:'Archive', last_enriched_at:new Date(Date.now()-72*3600000)}];
    if (text.includes('UPDATE games SET is_refreshing')) return [];
    return text;
  });
  const batch = await reEnrichBatch(sql as never,{limit:2});
  expect(limits).toEqual([1,1]);
  expect(batch.coverage).toEqual({compactSuccess:0, fullSuccess:0, supplementalSuccess:0, batchedIgdb:0, priority:1, rotating:1, locked:2, missing:1, oldestHours:72, deferred:0, exceptions:0});
  expect(batch.refreshed).toBe(0);
});
