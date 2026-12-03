import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchGamesState } from "@/lib/search";
import { readEdgePreparedBrowse, usesEdgePreparedBrowse } from "./edge-prepared-browse";

const state: SearchGamesState = { query: "", genre: "", year: "", platform: "All", monetization: "All", sort: "relevance", page: 1 };
const data = { page: 1, pageSize: 25, total: 1, totalIsExact: true, hasMore: false,
  items: [{ id: "3d1931b3-14bf-4c68-8c77-207b819bc4b2", slug: "hades" }] };
const answer = (result: unknown = data, generation = "a".repeat(64)) => Response.json({ success: true, data: result }, {
  headers: { "Cache-Control": "private, no-store", "X-Verdict-Catalogue-Generation": generation },
});

describe("the staged server-only Browse scope", () => {
  beforeEach(() => {
    vi.stubEnv("VERDICT_EDGE_BROWSE_ENABLED", "true");
    vi.stubEnv("VERDICT_EDGE_BROWSE_EXPIRES_AT", "2099-01-01T00:00:00Z");
    vi.stubEnv("VERDICT_EDGE_BROWSE_ORIGIN", "https://browse.account.workers.dev");
    vi.stubEnv("VERDICT_EDGE_BROWSE_KEY", "b".repeat(64));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("admits only the unfiltered prepared sorts and trusts the secured current generation", async () => {
    const send = vi.fn(async () => answer());
    vi.stubGlobal("fetch", send);
    expect(await readEdgePreparedBrowse(state)).toEqual(data);
    expect(usesEdgePreparedBrowse({ ...state, sort: "recently-added" })).toBe(true);
    expect(await readEdgePreparedBrowse({ ...state, query: "Hades" })).toBeNull();
    expect(await readEdgePreparedBrowse({ ...state, sort: "trending" })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual([expect.any(URL), expect.objectContaining({
      cache: "no-store", redirect: "error", headers: { Authorization: `Bearer ${"b".repeat(64)}` },
    })]);
  });

  it("falls back for incomplete pages, missing generation and provider failure", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(answer({ ...data, total: 28 }))
      .mockResolvedValueOnce(answer(data, ""))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", send);
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
  });

  it("stops contacting the Worker when the configured snapshot expires", async () => {
    vi.stubEnv("VERDICT_EDGE_BROWSE_EXPIRES_AT", "2020-01-01T00:00:00Z");
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    await expect(readEdgePreparedBrowse(state)).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
