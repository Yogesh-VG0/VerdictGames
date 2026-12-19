const allowed = new Set([
  "/api/gx/news/feed", "/api/gx/news/popular", "/api/gx/deals",
  "/api/gx/free-to-play", "/api/gx/calendar", "/api/calendar", "/api/rawg/lists",
]);
const snapshotHeaders = [
  "x-verdict-news-source", "x-verdict-news-fetched-at",
  "x-verdict-deals-source", "x-verdict-deals-fetched-at",
];
const limit = 768 * 1024;

export async function previewEdgeGX(request: Request, env: NodeJS.ProcessEnv, send = fetch) {
  if (env.VERCEL_ENV !== "preview" || env.VERDICT_PREVIEW_EDGE_GX !== "1" || request.method !== "GET") return null;
  const incoming = new URL(request.url);
  if (!allowed.has(incoming.pathname)) return null;
  const url = new URL(incoming.pathname, "https://www.verdict.games");
  if (incoming.pathname === "/api/gx/calendar" || incoming.pathname === "/api/calendar") {
    const month = incoming.searchParams.get("month");
    if (month && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) return null;
    if (month) url.searchParams.set("month", month);
    const limit = incoming.searchParams.get("limit");
    if (incoming.pathname === "/api/calendar" && limit && /^\d{1,3}$/.test(limit) &&
        Number(limit) >= 1 && Number(limit) <= 200) url.searchParams.set("limit", limit);
  }
  if (incoming.pathname === "/api/rawg/lists") {
    for (const key of ["type", "page", "pageSize", "year", "genre", "sort", "platform"]) {
      const value = incoming.searchParams.get(key);
      if (value && value.length <= 48) url.searchParams.set(key, value);
    }
  }
  const headers = { "content-type": "application/json", "cache-control": "private, no-store" };
  const unavailable = () => Response.json({ success: false, error: "Feed temporarily unavailable." }, { status: 503, headers });
  try {
    const response = await send(url, { headers: { accept: "application/json" }, cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(6_000) });
    if (response.status !== 200 || !response.body ||
        !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return unavailable();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return unavailable();
      }
      chunks.push(value);
    }
    const out = new Headers(headers);
    for (const name of snapshotHeaders) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(new Blob(chunks), { headers: out });
  } catch {
    return unavailable();
  }
}
