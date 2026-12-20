import { timingSafeEqual } from "node:crypto";
import { parseSearchPageState } from "@/lib/search";
import { chartFields } from "@/lib/utils/chart-filters.mjs";
import { createHybridCatalogueClient } from "./hybrid-catalogue-client";

const keys = new Set(["q", "genre", "platform", "year", "monetization", "sort", "page", "after",
  ...chartFields, "minReviews", "mode"]);
const tokenPattern = /^[a-f0-9]{64}$/;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff", "Content-Type": "application/json; charset=utf-8" };
const error = (status: number, retryAfter?: string) => new Response('{"success":false}', {
  status, headers: { ...headers, ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
});

export function createVercelCataloguePreview(env: NodeJS.ProcessEnv, send = fetch) {
  return async (request: Request): Promise<Response> => {
    const caller = env.VERDICT_PREVIEW_CALLER_KEY ?? "";
    const supplied = request.headers.get("authorization") ?? "";
    if (env.VERCEL_ENV !== "preview" || request.method !== "GET" || request.headers.has("origin") ||
        !tokenPattern.test(caller) || !/^Bearer [a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(caller), Buffer.from(supplied.slice(7)))) return error(404);
    const url = new URL(request.url);
    const fields = [...url.searchParams.keys()];
    const company = fields.includes("developer") || fields.includes("publisher");
    if (url.search.length > (company ? 2816 : 768) || fields.length !== new Set(fields).size ||
        fields.some(key => !keys.has(key))) return error(400);
    const { games } = parseSearchPageState(url.searchParams);
    if (games.discoveryError ||
        (url.searchParams.has("sort") && url.searchParams.get("sort") !== games.sort)) return error(400);
    try {
      const upstream = createHybridCatalogueClient(env.VERDICT_CATALOGUE_ORIGIN ?? "",
        env.VERDICT_CATALOGUE_KEY ?? "", env.VERDICT_CATALOGUE_GENERATION ?? "", send);
      const reply = await upstream(games);
      if (reply.status !== 200) return error(reply.status, reply.retryAfter);
      return new Response(reply.body, { headers: { ...headers, "X-Verdict-Catalogue-Generation": reply.generation } });
    } catch {
      return error(503, "60");
    }
  };
}
