import { visibilityPermitsServing } from "../database/withdrawal-ledger.mjs";

export const scopedOriginFallbackParameter = "__vg_incumbent";

// The Vercel rewrite excludes this query parameter. Direct denials still run first.
export function withScopedExpiryFallback(worker, release, clock = Date.now) {
  const { canonicalOrigin, workerOrigin, generation, expiresAt, publicDocuments } = release;
  const documents = new Set(publicDocuments);
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const sitemap = url.pathname === "/sitemap.xml" || url.pathname === "/sitemap-catalogue.xml";
      if (clock() < expiresAt || (url.origin !== canonicalOrigin && url.origin !== workerOrigin) ||
          (request.method !== "GET" && request.method !== "HEAD") ||
          request.headers.has("RSC") || request.headers.has("Authorization") ||
          url.searchParams.has(scopedOriginFallbackParameter) ||
          (!sitemap && !documents.has(url.pathname.replace(/\/$/, "")))) {
        return worker.fetch(request, env);
      }

      if (env.SCOPED_PUBLIC_CATALOGUE_ENABLED !== "1" || env.PUBLIC_CATALOGUE_GENERATION !== generation ||
          !await visibilityPermitsServing(env.VISIBILITY, generation, generation)) {
        return worker.fetch(request, env);
      }

      const fallback = new URL(sitemap ? "/sitemap.xml" : url.pathname, canonicalOrigin);
      if (!sitemap) fallback.search = url.search;
      fallback.searchParams.set(scopedOriginFallbackParameter, "1");
      return new Response(null, { status: 307, headers: {
        Location: fallback.href, "Cache-Control": "no-store", "CDN-Cache-Control": "no-store",
      } });
    },
  };
}
