import { describe, expect, it, vi } from "vitest";
import { previewEdgeGX } from "./preview-edge-gx";

const env: NodeJS.ProcessEnv = { NODE_ENV: "test", VERCEL_ENV: "preview", VERDICT_PREVIEW_EDGE_GX: "1" };
const request = (path: string, init?: RequestInit) => new Request("https://preview.example.test" + path, init);

describe("protected preview public GX reads", () => {
  it("uses only the canonical edge and strips credentials, arbitrary query fields and cookies", async () => {
    const send = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://www.verdict.games/api/gx/calendar?month=2026-12");
      expect(init?.headers).toEqual({ accept: "application/json" });
      expect(init?.redirect).toBe("error");
      return Response.json({ success: true, data: [] }, { headers: { "set-cookie": "ignored=1",
        "x-verdict-news-source": "data-cache-path" } });
    });
    const response = await previewEdgeGX(request("/api/gx/calendar?month=2026-12&redirect=other", {
      headers: { cookie: "session=private", authorization: "Bearer private" },
    }), env, send);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("set-cookie")).toBeNull();
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
    expect(send).toHaveBeenCalledOnce();
  });

  it("limits offload to opt-in preview public GET routes", async () => {
    const send = vi.fn<typeof fetch>();
    expect(await previewEdgeGX(request("/api/gx/deals"), { ...env, VERCEL_ENV: "production" }, send)).toBeNull();
    expect(await previewEdgeGX(request("/api/gx/deals", { method: "POST" }), env, send)).toBeNull();
    expect(await previewEdgeGX(request("/api/gx/highlights"), env, send)).toBeNull();
    expect(await previewEdgeGX(request("/api/gx/calendar?month=invalid"), env, send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("returns an unavailable response for failed or oversized upstream bodies", async () => {
    for (const upstream of [new Response(null, { status: 500 }),
      new Response("x".repeat(768 * 1024 + 1), { headers: { "content-type": "application/json" } })]) {
      const send = vi.fn<typeof fetch>().mockResolvedValue(upstream);
      expect((await previewEdgeGX(request("/api/gx/news/feed"), env, send))?.status).toBe(503);
    }
  });

  it("keeps Explore's source selection and pagination on the canonical public route", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, data: [] }));
    const response = await previewEdgeGX(request("/api/rawg/lists?type=popular-in-year&sort=popular&year=2025&page=2&nonce=ignored"), env, send);
    expect(response?.status).toBe(200);
    expect(String(send.mock.calls[0][0])).toBe(
      "https://www.verdict.games/api/rawg/lists?type=popular-in-year&page=2&year=2025&sort=popular",
    );
  });
});
