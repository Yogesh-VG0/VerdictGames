import { jsonError, jsonOk } from "@/lib/api/response";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import {
  GX_FEEDS_API_CACHE_CONTROL,
  GX_FEEDS_REVALIDATE_SECONDS,
  GX_GAME_SNAPSHOT_MAX_FRESH_MS,
  loadGXDeals,
} from "@/lib/services/gx-feeds";

export const revalidate = 300;
export const maxDuration = 15;
// This route depends on an external provider. Keep its CDN/data cache, but do
// not make a provider outage block a production build.
export const dynamic = "force-dynamic";

if (GX_FEEDS_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("GX deals API route revalidate must match the shared GX feeds contract.");
}

export async function GET() {
  try {
    const { data, source, fetchedAt } = await boundedHomepageRead(9000, loadGXDeals);
    const age = Date.now() - Date.parse(fetchedAt ?? "");
    // A stale snapshot can still be displayed while the data cache refreshes.
    // Keep the edge cache from storing that stale response again.
    const cacheControl = age >= 0 && age < GX_GAME_SNAPSHOT_MAX_FRESH_MS
      ? GX_FEEDS_API_CACHE_CONTROL : "no-store";
    const response = jsonOk(data, 200, { cacheControl });
    response.headers.set("x-verdict-deals-source", source === "live" ? "provider-refresh" : "durable-cache");
    if (fetchedAt) response.headers.set("x-verdict-deals-fetched-at", fetchedAt);
    return response;
  } catch {
    return jsonError("Feed temporarily unavailable. Please try again.", 503);
  }
}
