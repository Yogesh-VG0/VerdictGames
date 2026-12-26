import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ feed: vi.fn(), popular: vi.fn(), fallback: vi.fn(), write: vi.fn(), cachedValue: vi.fn() }));
vi.mock("@/lib/external/gxcorner", () => ({ getGXNewsFeed: mocks.feed, getGXPopularNews: mocks.popular }));
vi.mock("@/lib/external/gx-cache", () => ({ gxFetchWithCache: mocks.fallback, writeGXFeedSnapshot: mocks.write }));
vi.mock("next/cache", () => ({
  unstable_cache: (load: (key: string) => unknown) => async (key: string, hour: number) => mocks.cachedValue(key, hour) ?? load(key),
}));

import { loadPublicGXNews } from "./gx-news-cache";

const articles = [{ title: "A public GX game headline" }];

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("public GX news data cache", () => {
  it("shares cold reads and durable writes while keeping the two feeds independent", async () => {
    mocks.feed.mockResolvedValue(articles);
    mocks.popular.mockResolvedValue(articles);
    await Promise.all([loadPublicGXNews("news_feed"), loadPublicGXNews("news_feed"), loadPublicGXNews("news_popular")]);
    expect(mocks.feed).toHaveBeenCalledTimes(1);
    expect(mocks.popular).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenCalledTimes(2);
  });

  it("uses a fresh key after an idle hour without changing a cached article timestamp", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(7_199_999);
    mocks.cachedValue.mockResolvedValue({ data: articles, fetchedAt: 7_100_000 });
    await loadPublicGXNews("news_feed");
    clock.mockReturnValue(7_200_000);
    const result = await loadPublicGXNews("news_feed");
    expect(mocks.cachedValue.mock.calls).toEqual([["news_feed", 1], ["news_feed", 2]]);
    expect(result.fetchedAt).toBe(new Date(7_100_000).toISOString());
  });
  it("loads public data without consulting the durable fallback", async () => {
    mocks.feed.mockResolvedValue(articles);
    const result = await loadPublicGXNews("news_feed");
    expect(result).toEqual({ data: articles, source: "data-cache", fetchedAt: expect.any(String) });
    expect(mocks.cachedValue).toHaveBeenCalledWith("news_feed", expect.any(Number));
    expect(mocks.popular).not.toHaveBeenCalled();
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith("news_feed", articles, result.fetchedAt);
    expect(mocks.fallback).not.toHaveBeenCalled();
  });

  it("keeps the last good cache entry within the existing stale cap", async () => {
    const fetchedAt = Date.now() - 71 * 60_000;
    mocks.cachedValue.mockResolvedValue({ data: articles, fetchedAt });
    expect(await loadPublicGXNews("news_popular")).toEqual({
      data: articles, source: "data-cache", fetchedAt: new Date(fetchedAt).toISOString(),
    });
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
    const fetchedAt = new Date(Date.now() - 90 * 60_000).toISOString();
    mocks.fallback.mockImplementation(async (_key, live) => {
      await expect(live()).rejects.toThrow();
      return { data: articles, source: "cache", fetchedAt };
    });
    expect(await loadPublicGXNews("news_feed")).toEqual({ data: articles, source: "cache", fetchedAt });
    expect(mocks.feed).toHaveBeenCalledTimes(1);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
