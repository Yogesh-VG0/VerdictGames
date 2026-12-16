import { jsonError, jsonOk } from "@/lib/api/response";
import { loadPublicGXNews } from "@/lib/external/gx-news-cache";
import { publicFeedCacheControl } from "@/lib/services/gx-feed-freshness";
import type { GXNewsItem } from "@/lib/types";
import { isRelevantGamingHeadline } from '@/lib/utils/news-relevance';

export const dynamic = "force-dynamic";

export async function GET() {
  const { data: raw, source, fetchedAt } = await loadPublicGXNews("news_popular");
  if (source === "empty") {
    return jsonError("Gaming news is temporarily unavailable.", 503);
  }
  const news: GXNewsItem[] = raw.filter(a => isRelevantGamingHeadline(a.title, a.real_url || a.display_url)).map((a) => ({
    id: a.article_id,
    title: a.title,
    image: a.image,
    url: a.real_url || a.display_url,
    publisherName: a.publisher_name,
    publisherFavicon: a.publisher_favicon,
    related: a.related,
  }));
  const response = jsonOk(news, 200, { cacheControl: publicFeedCacheControl(fetchedAt) });
  response.headers.set("x-verdict-news-source", source === "data-cache" ? "data-cache-path" :
    source === "live" ? "provider-refresh" : "durable-fallback");
  if (fetchedAt) response.headers.set("x-verdict-news-fetched-at", fetchedAt);
  return response;
}
