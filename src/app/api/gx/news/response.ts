import { jsonError, jsonOk } from "@/lib/api/response";
import { loadPublicGXNews } from "@/lib/external/gx-news-cache";
import { publicFeedCacheControl } from "@/lib/services/gx-feed-freshness";
import { publicNews } from "@/lib/utils/news-feed";

export async function publicNewsResponse(key: "news_feed" | "news_popular") {
  let { data: raw, source, fetchedAt } = await loadPublicGXNews(key);
  let news = Array.isArray(raw) ? publicNews(raw) : [];
  let latestFallback = false;
  if (key === "news_popular" && (source === "empty" || !news.length)) {
    ({ data: raw, source, fetchedAt } = await loadPublicGXNews("news_feed"));
    news = Array.isArray(raw) ? publicNews(raw) : [];
    latestFallback = true;
  }
  if (source === "empty" || !news.length) {
    return jsonError("Gaming news is temporarily unavailable.", 503);
  }
  const response = jsonOk(news, 200, { cacheControl: publicFeedCacheControl(fetchedAt, Date.now(), "news") });
  response.headers.set("x-verdict-news-source", source === "data-cache" ? "data-cache-path" :
    source === "live" ? "provider-refresh" : "durable-fallback");
  if (latestFallback) response.headers.set("x-verdict-news-feed", "latest-fallback");
  if (fetchedAt) response.headers.set("x-verdict-news-fetched-at", fetchedAt);
  return response;
}
