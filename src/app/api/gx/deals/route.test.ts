import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import { loadGXDeals } from "@/lib/services/gx-feeds";

vi.mock("@/lib/services/gx-feeds", () => ({
  GX_FEEDS_API_CACHE_CONTROL: "s-maxage=300, stale-while-revalidate=3600",
  GX_FEEDS_REVALIDATE_SECONDS: 300,
  GX_GAME_SNAPSHOT_MAX_FRESH_MS: 3_600_000,
  loadGXDeals: vi.fn(),
}));

afterEach(() => vi.restoreAllMocks());

describe("deals cache freshness", () => {
  it.each([
    [0, "public, s-maxage=300, stale-while-revalidate=60"],
    [3_290_000, "public, s-maxage=300, stale-while-revalidate=10"],
    [3_590_000, "public, s-maxage=10"],
    [-1, "no-store"],
    [3_600_000, "no-store"],
  ])("sets cache policy for a snapshot aged %d ms", async (age, policy) => {
    const now = Date.parse("2026-12-12T08:33:40Z");
    vi.spyOn(Date, "now").mockReturnValue(now);
    const fetchedAt = new Date(now - age).toISOString();
    vi.mocked(loadGXDeals).mockResolvedValue({ data: [], source: "live", fetchedAt });

    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(policy);
    expect(response.headers.get("x-verdict-deals-fetched-at")).toBe(fetchedAt);
  });
});
