import { visibilityPermitsServing } from "../database/withdrawal-ledger.mjs";

const noStore = { "Cache-Control": "no-store", "CDN-Cache-Control": "no-store" };
const security = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self'; connect-src 'self'; frame-src https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
};
const unavailable = () => new Response(null, { status: 503,
  headers: { ...noStore, "Retry-After": "60", "X-Robots-Tag": "noindex" } });

function certifiedRuntime(assets, resource) {
  if (assets.has(resource)) return resource;
  if (!resource.startsWith("/catalogue-runtime/_next/static/")) return;
  const physical = resource.slice("/catalogue-runtime".length);
  if (assets.has(physical)) return physical;
}

const withoutTrailingSlash = path => path.endsWith("/") ? path.slice(0, -1) : path;

export function panelPayload(api, payload) {
  if (api.index === undefined) return payload;
  const item = payload?.[api.index];
  if (!Array.isArray(payload) || payload.length !== api.count || item?.id !== api.id ||
      item.kind !== api.kind || !item.data) throw Error("Panel identity mismatch");
  return item.data;
}

// The predecessor may share this asset binding only with a byte-identical
// inventory. Its own visibility and shorter clocks still apply independently.
export function createHandoffDocuments(release, previous, clock = Date.now) {
  const next = createCurrentPublicDocuments(release,clock);
  const old = createCurrentPublicDocuments({...release,...previous},clock);
  return { async fetch(request,env) {
    if (env.PUBLIC_CATALOGUE_GENERATION !== release.generation) return unavailable();
    const wanted=request.headers.get('x-verdict-request-generation');
    if (wanted===release.generation) return next.fetch(request,env);
    if (wanted!==null && wanted!==previous.generation) return unavailable();
    if (wanted===null && clock()>=previous.expiresAt) return next.fetch(request,env);
    return old.fetch(request,{...env,PUBLIC_CATALOGUE_GENERATION:previous.generation});
  }};
}

export function createCurrentPublicDocuments(release, clock = Date.now) {
  const documents = new Map(release.documents);
  const runtime = new Set([...(release.runtime ?? []), ...(release.sitemaps ?? [])]);
  const aliases = new Map(release.aliases);
  const gameApi = new Map(release.gameApi);
  return { async fetch(request, env) {
    const url = new URL(request.url);
    const missing = () => new Response(null, { status: 404, headers: noStore });
    if (url.origin !== release.origin) return missing();
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { ...noStore, Allow: "GET, HEAD" } });
    }
    const pathname = url.pathname;
    let resource;
    try { resource = decodeURIComponent(pathname); } catch { return missing(); }
    const path = withoutTrailingSlash(resource);
    const canonical = aliases.get(path) ?? path;
    const igdbInventory = pathname === release.igdbInventory?.path ? release.igdbInventory : null;
    const api = gameApi.get(path);
    const file = documents.get(canonical) ?? igdbInventory?.path ?? api?.file ?? certifiedRuntime(runtime, resource);
    if (!file) return missing();
    const expiry = api ? Math.min(api.expiresAt, release.expiresAt) : release.expiresAt;
    const permits = async () => clock() < expiry &&
      await visibilityPermitsServing(env.VISIBILITY, release.generation, release.generation) &&
      clock() < expiry;
    if (env.PUBLIC_CATALOGUE_GENERATION !== release.generation || !env.ASSETS || !await permits()) return unavailable();
    if (documents.has(canonical) && canonical !== pathname) {
      return new Response(null, { status: aliases.has(path) ? 307 : 308,
        headers: { ...noStore, Location: canonical + url.search } });
    }
    try {
      // Fetch only the version's certified path. Incoming cookies, ETags and
      // query strings never reach the byte store.
      const bytes = await env.ASSETS.fetch(new Request(new URL(file, release.origin), { method: request.method }));
      if (api && bytes.status === 200) {
        const headers = new Headers({ ...noStore, ...security, "X-Verdict-Generation": release.generation,
          "X-Verdict-Canonical-Slug": api.slug, "X-Verdict-Panel": api.kind, "Content-Type": "application/json" });
        let body = null;
        if (request.method === "GET" && api.kind === "system-requirements") {
          body = JSON.stringify(panelPayload(api, await bytes.json()));
        } else if (request.method === "GET") {
          const parsed = Number(url.searchParams.get("limit") ?? "4");
          const limit = Number.isFinite(parsed) ? Math.min(Math.max(Math.trunc(parsed), 1), 12) : 4;
          const { all, quality } = panelPayload(api, await bytes.json());
          body = JSON.stringify({ success: true, data: (quality.length >= limit ? quality : all).slice(0, limit) });
        }
        return await permits() ? new Response(body, { headers }) : unavailable();
      }
      if (bytes.status !== 200 || !await permits()) {
        await bytes.body?.cancel();
        return unavailable();
      }
      const headers = new Headers({ ...noStore, ...security, "X-Verdict-Generation": release.generation,
        "X-Verdict-Catalogue-Until": String(release.expiresAt) });
      const contentType = bytes.headers.get("Content-Type");
      if (contentType) headers.set("Content-Type", contentType);
      if (igdbInventory) {
        headers.set("X-Robots-Tag", "noindex");
        headers.set("X-Verdict-Artifact-Sha256", igdbInventory.sha256);
      }
      return new Response(bytes.body, { status: 200, headers });
    } catch {
      return unavailable();
    }
  } };
}

/** Worker Route in front of the incumbent origin. Attach only after origin and quota acceptance. */
export function createCurrentPublicRoute(release, originFetch = fetch, clock = Date.now) {
  const documents = createCurrentPublicDocuments(release, clock);
  const pages = new Set([...release.documents, ...release.aliases].map(([path]) => path)
    .filter(path => /^\/(game|developers)\//.test(path)));
  const assets = new Set([...(release.runtime ?? []), ...(release.sitemaps ?? [])]);
  const apis = new Set((release.gameApi ?? []).map(([path]) => path));
  return { async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== release.origin) return new Response(null, { status: 404, headers: noStore });
    let resource;
    try { resource = decodeURIComponent(url.pathname); }
    catch { return new Response(null, { status: 404, headers: noStore }); }
    const path = withoutTrailingSlash(resource);
    const page = pages.has(path);
    const api = apis.has(path);
    if (resource === "/game-api-assets" || resource.startsWith("/game-api-assets/") ||
        (path.endsWith(".html") && pages.has(path.slice(0, -5)))) {
      return new Response(null, { status: 404, headers: noStore });
    }
    const runtime = certifiedRuntime(assets, resource);
    if (!runtime && resource.startsWith("/catalogue-runtime/")) return new Response(null, { status: 404, headers: noStore });
    const inventory = url.pathname === release.igdbInventory?.path;
    const publicRead = request.method === 'GET' || request.method === 'HEAD';
    const personalised = request.headers.has('Authorization') || request.headers.has('Cookie');
    const navigation = url.searchParams.has('_rsc') || request.headers.has('RSC') || request.headers.has('Next-Router-State-Tree');
    if (publicRead && (runtime || inventory || (!personalised && !navigation && (page || api)))) {
      return documents.fetch(request, env);
    }
    // Do not bypass a withdrawn or expired generation for a personalized game
    // read. Auth callbacks and other incumbent paths remain outside this lane.
    const needsFence = publicRead && (page || api);
    const stillCurrent = async () => env.PUBLIC_CATALOGUE_GENERATION === release.generation && clock() < release.expiresAt &&
      await visibilityPermitsServing(env.VISIBILITY, release.generation, release.generation) && clock() < release.expiresAt;
    if (needsFence && !await stillCurrent()) return unavailable();
    // Preserve the exact URL, verb, cookies and response from the incumbent.
    const result = await originFetch(request, { cache: 'no-store', redirect: 'manual' });
    if (needsFence && !await stillCurrent()) {
      await result.body?.cancel();
      return unavailable();
    }
    return result;
  } };
}
