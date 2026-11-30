import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ feed: vi.fn(), popular: vi.fn(), fallback: vi.fn(), write: vi.fn(), cachedValue: vi.fn() }));
vi.mock("@/lib/external/gxcorner", () => ({ getGXNewsFeed: mocks.feed, getGXPopularNews: mocks.popular }));
vi.mock("@/lib/external/gx-cache", () => ({ gxFetchWithCache: mocks.fallback, writeGXFeedSnapshot: mocks.write }));
vi.mock("next/cache", () => ({
  unstable_cache: (load: (key: string) => unknown) => async (key: string) => mocks.cachedValue(key) ?? load(key),
}));

import { loadPublicGXNews } from "./gx-news-cache";

const articles = [{ title: "A public GX game headline" }];

afterEach(() => vi.resetAllMocks());

describe("public GX news data cache", () => {
  it("loads public data without consulting the durable fallback", async () => {
    mocks.feed.mockResolvedValue(articles);
    expect(await loadPublicGXNews("news_feed")).toEqual({ data: articles, source: "data-cache" });
    expect(mocks.cachedValue).toHaveBeenCalledWith("news_feed");
    expect(mocks.popular).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith("news_feed", articles, expect.any(String));
    expect(mocks.fallback).not.toHaveBeenCalled();
  });

  it("keeps the last good cache entry within the existing stale cap", async () => {
    mocks.cachedValue.mockResolvedValue({ data: articles, fetchedAt: Date.now() - 71 * 60_000 });
    expect(await loadPublicGXNews("news_popular")).toEqual({ data: articles, source: "data-cache" });
    expect(mocks.popular).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.fallback).not.toHaveBeenCalled();
  });

  it("falls back after expiry and retains the normal live recovery fetch", async () => {
    mocks.cachedValue.mockResolvedValue({ data: articles, fetchedAt: Date.now() - 121 * 60_000 });
    mocks.fallback.mockResolvedValue({ data: [], source: "empty" });
    expect(await loadPublicGXNews("news_popular")).toMatchObject({ source: "empty" });
    expect(mocks.fallback).toHaveBeenCalledWith("news_popular", mocks.popular, 3_600_000);
  });

  it.each([[], new Error("provider failed")])("uses durable recovery without repeating an unusable provider attempt", async (result) => {
    if (result instanceof Error) mocks.feed.mockRejectedValue(result);
    else mocks.feed.mockResolvedValue(result);
    mocks.fallback.mockImplementation(async (_key, live) => {
      await expect(live()).rejects.toThrow();
      return { data: articles, source: "cache" };
    });
    expect(await loadPublicGXNews("news_feed")).toEqual({ data: articles, source: "cache" });
    expect(mocks.feed).toHaveBeenCalledTimes(1);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
