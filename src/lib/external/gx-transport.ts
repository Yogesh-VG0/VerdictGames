import { homepageSignal } from "@/lib/services/homepage-budget";

// Eight fixed feeds, never visitor-supplied addresses. These guards complement
// the shared snapshots. A fresh serverless process starts without validators.
type Validator = { etag?: string; modified?: string; value: unknown };
type State = { failures: number; retryAt: number; validator?: Validator; pending?: Promise<unknown> };
const cap = 4 * 1024 * 1024;

async function readJSON(response: Response) {
  if (!response.body || Number(response.headers.get("content-length")) > cap) {
    await response.body?.cancel();
    throw new Error("GX feed size unavailable or excessive");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "", received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > cap) {
      await reader.cancel();
      throw new Error("GX feed exceeded the size limit");
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as unknown;
}

function retryTime(value: string | null, now: number) {
  if (!value) return 0;
  const until = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(until) && until > now ? until : 0;
}

export function createGXTransport() {
  const feeds = new Map<string, State>();
  const throttled = new Map<string, number>();

  return async function read<T>(url: string, revalidateSeconds = 3600): Promise<T> {
    const { origin, pathname } = new URL(url);
    if (origin !== "https://proxy.gxcorner.games" && origin !== "https://api.news.gxcorner.games")
      throw new Error("Unexpected GX origin");
    const state: State = feeds.get(url) ?? { failures: 0, retryAt: 0 };
    if (!feeds.has(url) && feeds.size >= 8) throw new Error("Unexpected GX feed");
    feeds.set(url, state);
    if (state.pending) return state.pending as Promise<T>;
    if (Date.now() < Math.max(state.retryAt, throttled.get(origin) ?? 0))
      throw new Error("GX refresh deferred");

    const refresh = async () => {
      // Use validators only for uncached requests. Mixing them into Next's
      // fetch cache would multiply cache keys and could replay bare 304s.
      const previous = state.validator;
      const headers: Record<string, string> = {};
      if (previous?.etag) headers["If-None-Match"] = previous.etag;
      else if (previous?.modified) headers["If-Modified-Since"] = previous.modified;
      const response = await fetch(url, {
        ...(revalidateSeconds > 0 ? { next: { revalidate: revalidateSeconds } } : { cache: "no-store" as const }),
        headers, redirect: "error", credentials: "omit", signal: homepageSignal(AbortSignal.timeout(5000)),
      });
      if (response.status === 304 && previous) return previous.value;
      if (!response.ok) {
        const now = Date.now();
        state.retryAt = retryTime(response.headers.get("retry-after"), now);
        if (response.status === 429)
          throttled.set(origin, Math.max(throttled.get(origin) ?? 0, now + 60_000, state.retryAt));
        await response.body?.cancel();
        throw new Error("GX response " + response.status);
      }
      const value = await readJSON(response);
      const section = (value as { data?: { sectionType?: { games?: unknown; highlights?: unknown }[] } })?.data?.sectionType?.[0];
      const rows = origin === "https://api.news.gxcorner.games"
        ? (pathname === "/news/popular" ? value : (value as { news?: unknown })?.news)
        : pathname.startsWith("/desktop/highlights/") ? section?.highlights : section?.games;
      if (!Array.isArray(rows) || !rows.length || rows.some(row => !row || typeof row !== "object"))
        throw new Error("Unusable GX feed");
      const etag = response.headers.get("etag") || undefined;
      const modified = response.headers.get("last-modified") || undefined;
      state.validator = !revalidateSeconds && (etag || modified) &&
        !/\b(?:no-store|private)\b/i.test(response.headers.get("cache-control") ?? "")
        ? { etag, modified, value } : undefined;
      return value;
    };

    // Never sleep or retry inside a request. Further failures increase the
    // deferral from 30 seconds to a local cap of 30 minutes. Retry-After wins.
    state.pending = refresh().then(value => {
      state.failures = 0;
      state.retryAt = 0;
      return value;
    }, error => {
      state.failures = Math.min(state.failures + 1, 7);
      const delay = Math.min(30 * 60_000, 30_000 * 2 ** (state.failures - 1));
      state.retryAt = Math.max(state.retryAt, Date.now() + delay);
      throw error;
    }).finally(() => { state.pending = undefined; });
    return state.pending as Promise<T>;
  };
}
