import { jsonError, jsonOk } from "@/lib/api/response";
import { publicFeedCacheControl } from "@/lib/services/gx-feed-freshness";
import { loadHomepageDeals } from "@/lib/services/gx-feeds";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await loadHomepageDeals();
    return jsonOk(rows, 200, { cacheControl: publicFeedCacheControl(rows[0]?.fetchedAt) });
  } catch {
    return jsonError("Deals are temporarily unavailable.", 503);
  }
}
