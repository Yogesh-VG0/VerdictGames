import type { SearchGamesState } from "@/lib/search";

export type CatalogueRequest = SearchGamesState & { after?: string };
export type CatalogueReply =
  | { status: 200; generation: string; body: Uint8Array<ArrayBuffer>; browseLease?: { certificate: string; expiresAt: number } }
  | { status: 400 | 409 | 429 | 503; retryAfter?: string };

const digest = /^[a-f0-9]{64}$/;
const limit = 384 * 1024;

// Server-only adapter for a configured origin. Request input never chooses
// the destination or forwards visitor cookies, tokens or headers.
export function createHybridCatalogueClient(origin: string, credential: string, generation: string | null, send = fetch) {
  const endpoint = new URL(origin);
  if (endpoint.protocol !== "https:" || endpoint.origin !== origin || !digest.test(credential) ||
      generation !== null && !digest.test(generation)) {
    throw new TypeError("Invalid catalogue service configuration.");
  }
  return async (request: CatalogueRequest): Promise<CatalogueReply> => {
    const { query, genre, platform, year, monetization, sort, page, after } = request;
    const params = new URLSearchParams({ q: query, genre, platform, year, monetization, sort, page: String(page) });
    if (after !== undefined) params.set("after", after);
    const url = new URL("/api/internal/catalogue?" + params, endpoint);
    if (url.pathname.length + url.search.length > 768 || !Number.isSafeInteger(page) || page < 1) return { status: 400 };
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
