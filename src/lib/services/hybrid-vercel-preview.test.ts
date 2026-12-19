import { describe, expect, it, vi } from "vitest";
import { createVercelCataloguePreview } from "./hybrid-vercel-preview";

const caller = "a".repeat(64);
const workerKey = "b".repeat(64);
const generation = "c".repeat(64);
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  VERCEL_ENV: "preview",
  VERDICT_PREVIEW_CALLER_KEY: caller,
  VERDICT_CATALOGUE_ORIGIN: "https://catalogue.example.test",
  VERDICT_CATALOGUE_KEY: workerKey,
  VERDICT_CATALOGUE_GENERATION: generation,
};

function preview(query: string, headers: HeadersInit = { authorization: `Bearer ${caller}` }) {
  return new Request(`https://preview.example.test/api/internal/catalogue-preview?${query}`, { headers });
}

describe("protected Vercel catalogue preview", () => {
  it("passes combined ranking filters and the cursor to the configured Cloudflare service", async () => {
    const cursor = `${generation}.20`;
    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(env.VERDICT_CATALOGUE_ORIGIN);
      expect(url.pathname).toBe("/api/internal/catalogue");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        sort: "highest-rated", developer: "FromSoftware", fromYear: "2018", toYear: "2025",
        minScore: "85", minReviews: "1000", mode: "co-op", page: "2", after: cursor,
      });
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${workerKey}`);
      expect(new Headers(init?.headers).has("cookie")).toBe(false);
      return Response.json({ success: true, data: [] }, {
        headers: { "cache-control": "private, no-store", "x-verdict-catalogue-generation": generation },
      });
    });
    const response = await createVercelCataloguePreview(env, send)(preview(
      `sort=highest-rated&developer=FromSoftware&fromYear=2018&toYear=2025&minScore=85&minReviews=1000&mode=co-op&page=2&after=${cursor}`,
      { authorization: `Bearer ${caller}`, cookie: "fixture=private" },
    ));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(["sort=highest-rated&minScore=101", "sort=highest-rated&developer=A&developer=B", "mode=unknown",
    "sort=highest-rated&page=2", "sort=highest-rated&fromYear=2025&toYear=2020"])(
    "rejects invalid filters before opening an upstream request (%s)",
    async query => {
      const send = vi.fn<typeof fetch>();
      expect((await createVercelCataloguePreview(env, send)(preview(query))).status).toBe(400);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("remains closed on production, browser-origin and unauthenticated requests", async () => {
    const send = vi.fn<typeof fetch>();
    const route = createVercelCataloguePreview(env, send);
    expect((await route(preview("sort=highest-rated", {}))).status).toBe(404);
    expect((await route(preview("sort=highest-rated", {
      authorization: `Bearer ${caller}`, origin: "https://www.verdict.games",
    }))).status).toBe(404);
    expect((await createVercelCataloguePreview({ ...env, VERCEL_ENV: "production" }, send)(
      preview("sort=highest-rated"),
    )).status).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });
});
