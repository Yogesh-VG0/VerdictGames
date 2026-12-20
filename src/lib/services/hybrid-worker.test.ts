import { expect, it, vi } from "vitest";
import { createHybridCatalogueWorker } from "../../../ops/catalogue/edge/hybrid-catalogue-worker.mjs";
import { preparedCatalogueKey } from "../../../ops/catalogue/edge/prepared-catalogue-key.mjs";
import { parseSearchPageState } from "@/lib/search";
import { createVercelCataloguePreview } from "./hybrid-vercel-preview";

const generation = "c".repeat(64);
const caller = "a".repeat(64);
const proof = "b".repeat(64);
const origin = "https://catalogue.example.test";
const pc = "sort=catalogue-rank&platform=PC&minReviews=100&mode=co-op";

function fixture(preparedOnly = false) {
  const dynamic = vi.fn(async (request: Request) =>
    Response.json({ success: true, data: Object.fromEntries(new URL(request.url).searchParams) },
      { headers: { "cache-control": "private, no-store" } }));
  const worker = createHybridCatalogueWorker({ generation, entries: [], preparedOnly, expiresAt: 200 },
    () => 100, () => ({ fetch: dynamic }));
  const bindings = {
    CATALOGUE_SERVICE_ORIGIN: origin, PROBE_KEY: proof, ISOLATED_CATALOGUE: "1",
    BROWSE_GENERATION: generation, READ_ADMISSION_GENERATION: generation, READ_ADMISSION_MODE: "r4-protected",
    READ_ADMISSION: {}, VISIBILITY: {}, CATALOGUE_BURST: {}, CATALOGUE_CLIENT_BURST: {},
  };
  const route = createVercelCataloguePreview({
    NODE_ENV: "test", VERCEL_ENV: "preview", VERDICT_PREVIEW_CALLER_KEY: caller,
    VERDICT_CATALOGUE_ORIGIN: origin, VERDICT_CATALOGUE_KEY: proof, VERDICT_CATALOGUE_GENERATION: generation,
  }, async (input, init) => worker.fetch(new Request(input, init), bindings));
  const read = (query: string) => route(new Request("https://preview.example.test/?" + query,
    { headers: { authorization: "Bearer " + caller } }));
  return { dynamic, read };
}

it.each([pc, "sort=highest-rated&developer=" + encodeURIComponent("遊".repeat(120)) + "&minScore=80"])(
  "retains advanced filters through the preview and hybrid Worker", async query => {
    const { read } = fixture();
    const result = await read(query);
    expect(result.status).toBe(200);
    expect((await result.json()).data).toMatchObject(Object.fromEntries(new URLSearchParams(query)));
  });

it("never serves an unrelated prepared page for an advanced search", async () => {
  const key = (query: string) => preparedCatalogueKey(parseSearchPageState(new URLSearchParams(query)).games);
  expect(key(pc)).toBe(pc);
  expect(key("sort=highest-rated&minScore=90&developer=Valve")).toBe("sort=highest-rated&developer=Valve&minScore=90");
  const { read, dynamic } = fixture(true);
  expect((await read(pc)).status).toBe(503);
  expect(dynamic).not.toHaveBeenCalled();
});
