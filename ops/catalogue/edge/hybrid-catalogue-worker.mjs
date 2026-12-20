import { parseSearchPageState } from "../../../src/lib/search.ts";
import { acceptsProof } from "./catalogue-proof.mjs";
import { bindPreparedCatalogue } from "./prepared-catalogue-binding.mjs";
import { preparedCatalogueKey } from "./prepared-catalogue-key.mjs";

import { chartFields } from "../../../src/lib/utils/chart-filters.mjs";

const allowed = new Set([...chartFields, "minReviews", "mode", "q", "genre", "platform", "year", "monetization", "sort", "page", "after"]);
const digest = /^[a-f0-9]{64}$/;
const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
const failure = (status, message) => Response.json({ success: false, error: message }, {
  status, headers: { ...headers, ...(status === 503 ? { "Retry-After": "60" } : {}) },
});

export function createHybridCatalogueWorker(pack, clock = Date.now, loadDynamic) {
  if (!Number.isSafeInteger(pack.expiresAt) || pack.entries.some(entry => entry.until > pack.expiresAt)) {
    throw new TypeError("Invalid catalogue generation expiry.");
  }
  const serve = bindPreparedCatalogue(pack, clock);
  const prepared = new Map(pack.entries.map(entry => [entry.key, entry]));
  let dynamic;
  return { async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/internal/catalogue" || url.origin !== env.CATALOGUE_SERVICE_ORIGIN ||
        request.method !== "GET" || !acceptsProof(request, env.PROBE_KEY) || request.headers.has("Origin")) {
      return failure(404, "Resource not found");
    }
    const keys = [...url.searchParams.keys()];
    const company = url.searchParams.has("developer") || url.searchParams.has("publisher");
    if (url.pathname.length + url.search.length > (company ? 3072 : 768) || keys.length !== new Set(keys).size ||
        keys.some(key => !allowed.has(key))) return failure(400, "Invalid catalogue query");
    const expected = request.headers.get("X-Verdict-Catalogue-Generation");
    if (!digest.test(expected ?? "") || expected !== pack.generation || env.BROWSE_GENERATION !== expected) {
      return failure(409, "Catalogue generation changed. Restart pagination.");
    }
    if (clock() >= pack.expiresAt) return failure(503, "Catalogue generation is being refreshed");
    if (env.ISOLATED_CATALOGUE !== "1" || env.READ_ADMISSION_MODE !== "r4-protected" ||
        env.READ_ADMISSION_GENERATION !== expected || !env.READ_ADMISSION || !env.VISIBILITY ||
        !env.CATALOGUE_BURST || !env.CATALOGUE_CLIENT_BURST) return failure(503, "Catalogue unavailable");
    const state = parseSearchPageState(url.searchParams).games;
    if (state.discoveryError || (url.searchParams.has("sort") && url.searchParams.get("sort") !== state.sort)) {
      return failure(400, "Invalid catalogue query");
    }
    const key = preparedCatalogueKey(state);
    const after = url.searchParams.get("after");
    const defaultEntry = prepared.get(key);
    const pageKey = after !== null ? key + "&after=" + encodeURIComponent(after) :
      state.page > 1 ? key + "&page=" + state.page : key;
    const defaultBrowse = key === "sort=" + state.sort;
    const defaultExpired = () => defaultBrowse && (!defaultEntry || clock() < defaultEntry.from || clock() >= defaultEntry.until);
    if (defaultExpired()) return failure(503, "Catalogue browse is being refreshed");
    let result;
    try {
      if (prepared.has(pageKey)) {
        const [serviceGate, edgeGate] = await Promise.all([
          env.CATALOGUE_BURST.limit({ key: "hybrid-catalogue-service" }),
          env.CATALOGUE_CLIENT_BURST.limit({ key: "hybrid-catalogue-service" }),
        ]);
        if (!serviceGate.success || !edgeGate.success) return failure(429, "Too many requests");
        result = await serve(pageKey, expected, env);
      }
      if (!result) {
        // Certified production packs can leave unmeasured combinations on the
        // incumbent. A miss must not borrow the cheap prepared admission lane.
        if (pack.preparedOnly === true || !loadDynamic) return failure(503, "Catalogue view is available on the incumbent");
        url.pathname = "/api/search";
        dynamic ??= loadDynamic();
        result = await (await dynamic).fetch(new Request(url, { headers: { Authorization: request.headers.get("Authorization") } }),
          { ...env, CERTIFIED_BROWSE_EXPIRY: "1" });
        if (result.ok && (clock() >= pack.expiresAt || defaultExpired())) {
          await result.body?.cancel();
          return failure(503, "Catalogue unavailable");
        }
      }
    } catch {
      return failure(503, "Catalogue unavailable");
    }
    if (result.status !== 200) return result;
    const reply = new Response(result.body, result);
    reply.headers.set("X-Verdict-Catalogue-Generation", expected);
    return reply;
  } };
}
