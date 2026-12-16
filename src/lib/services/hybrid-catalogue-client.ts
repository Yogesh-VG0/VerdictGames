import type { SearchGamesState } from "@/lib/search";

export type CatalogueReply =
  | { status: 200; generation: string; body: Uint8Array<ArrayBuffer>; browseLease?: { certificate: string; expiresAt: number } }
  | { status: 400 | 409 | 429 | 503; retryAfter?: string };

const digest = /^[a-f0-9]{64}$/;
const limit = 384 * 1024;

// Server-only adapter for a configured origin. Request input never chooses
// the destination or forwards visitor cookies, tokens or headers.
function createCatalogueRequester(origin: string, credential: string, generation: string | null, send: typeof fetch) {
  const endpoint = new URL(origin);
  if (endpoint.protocol !== "https:" || endpoint.origin !== origin || !digest.test(credential) ||
      generation !== null && !digest.test(generation)) {
    throw new TypeError("Invalid catalogue service configuration.");
  }
  return async (path: '/api/internal/catalogue' | '/api/internal/compare' | '/api/internal/activity' |
    '/api/internal/publication-projection', params: URLSearchParams): Promise<CatalogueReply> => {
    const url = new URL(path + '?' + params, endpoint);
    const companyScope = path === '/api/internal/catalogue' && (params.has('developer') || params.has('publisher'));
    if (url.pathname.length + url.search.length > (companyScope ? 3072 : 768)) return { status: 400 };
    try {
      const upstream = await send(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
        headers: { Authorization: "Bearer " + credential, ...(generation && { "X-Verdict-Catalogue-Generation": generation }) } });
      if (upstream.status !== 200) {
        await upstream.body?.cancel();
        if (upstream.status === 400 || upstream.status === 409) return { status: upstream.status };
        const retryAfter = upstream.headers.get("retry-after") ?? "";
        if (upstream.status === 429 || upstream.status === 503) {
          return { status: upstream.status, retryAfter: /^[1-9]\d{0,3}$/.test(retryAfter) ? retryAfter : "60" };
        }
        return { status: 503, retryAfter: "60" };
      }
      const responseGeneration = upstream.headers.get("x-verdict-catalogue-generation") ?? "";
      const certificate = upstream.headers.get('x-verdict-catalogue-certificate');
      const expiry = upstream.headers.get('x-verdict-catalogue-expires');
      const expiresAt = Number(expiry);
      const now = Date.now();
      const browseLease = certificate && digest.test(certificate) && /^\d{13}$/.test(expiry ?? '') &&
        expiresAt > now && expiresAt <= now + 86_400_000 ? { certificate, expiresAt } : undefined;
      if (!digest.test(responseGeneration) || generation !== null && responseGeneration !== generation ||
          ((certificate !== null || expiry !== null) && !browseLease) ||
          upstream.headers.get("cache-control") !== "private, no-store" ||
          !/^application\/json(?:;|$)/i.test(upstream.headers.get("content-type") ?? "") || !upstream.body) {
        await upstream.body?.cancel();
        return { status: 503, retryAfter: "60" };
      }
      const reader = upstream.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        if (bytes > limit) {
          await reader.cancel();
          return { status: 503, retryAfter: "60" };
        }
        chunks.push(next.value);
      }
      if (bytes === 0) return { status: 503, retryAfter: "60" };
      const body = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
      return { status: 200, generation: responseGeneration, body, ...(browseLease && { browseLease }) };
    } catch {
      return { status: 503, retryAfter: "60" };
    }
  };
}

export function createHybridCatalogueClient(origin: string, credential: string, generation: string | null, send = fetch) {
  const request = createCatalogueRequester(origin, credential, generation, send);
  return (state: SearchGamesState): Promise<CatalogueReply> => {
    const { query, genre, platform, year, monetization, sort, page, after, minReviews, mode } = state;
    if (!Number.isSafeInteger(page) || page < 1) return Promise.resolve({ status: 400 });
    const params = new URLSearchParams({ q: query, genre, platform, year, monetization, sort, page: String(page) });
    if (after !== undefined) params.set('after', after);
    for (const key of ['developer', 'publisher', 'fromYear', 'toYear', 'minScore'] as const)
      if (state[key] !== undefined) params.set(key, state[key]);
    if (minReviews !== undefined) params.set('minReviews', minReviews);
    if (mode !== undefined) params.set('mode', mode);
    return request('/api/internal/catalogue', params);
  };
}

export function createVerdictRankingClient(origin: string, credential: string) {
  const request = createCatalogueRequester(origin, credential, null, fetch);
  return (platform: string, page: number) => request('/api/internal/catalogue',
    new URLSearchParams({ sort: 'verdict-250', platform: platform || 'All', page: String(page) }));
}

export function createHybridCompareClient(origin: string, credential: string, send = fetch) {
  const request = createCatalogueRequester(origin, credential, null, send);
  return (g1: string, g2: string) => request('/api/internal/compare', new URLSearchParams({ g1, g2 }));
}

export function createHybridPublicationClient(origin: string, credential: string, send = fetch) {
  const request = createCatalogueRequester(origin, credential, null, send);
  return (slug: string, scope: { candidate: string; active: string; successor: string; certificate: string; peer?: string; ids?: string }) =>
    request('/api/internal/publication-projection', new URLSearchParams({ slug, ...scope }));
}

export function createHybridPlayerClient(origin: string, credential: string, send = fetch) {
  const request = createCatalogueRequester(origin, credential, null, send);
  return (slug: string) => request('/api/internal/activity', new URLSearchParams({ slug }));
}
