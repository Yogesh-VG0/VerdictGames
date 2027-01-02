import { unstable_cache } from "next/cache";
import { gxFetchWithCache, writeGXFeedSnapshot } from "@/lib/external/gx-cache";
import { getGXNewsFeed, getGXPopularNews } from "@/lib/external/gxcorner";
import { boundedHomepageRead } from "@/lib/services/homepage-budget";
import { sharePending } from "@/lib/services/saved-snapshot";

const hour = 60 * 60 * 1000;
const fetchers = { news_feed: getGXNewsFeed, news_popular: getGXPopularNews };

class NewsProviderUnavailable extends Error {}

// Include the hour in the key so the first request after a quiet period
// fills a new entry instead of receiving yesterday's background revalidation.
const cachedNews = unstable_cache(async (key: keyof typeof fetchers, cacheHour: number) => {
  void cacheHour; // Used only by the Next.js cache key.
  const data = await boundedHomepageRead(3500, fetchers[key]).catch(() => {
    throw new NewsProviderUnavailable("GX news is unavailable");
  });
  if (data.length === 0) throw new NewsProviderUnavailable("GX news is unavailable");
  const fetchedAt = Date.now();
  // Only the cache fill renews the independent outage copy.
  await writeGXFeedSnapshot(key, data, new Date(fetchedAt).toISOString());
  return { data, fetchedAt };
}, ["verdict-games-public-gx-news-v2"], { revalidate: 60 * 60, tags: ["public-gx-news"] });

// Coalesce saved news reads across warm requests without caching absent feeds.
const saved = new Map<keyof typeof fetchers,{until:number; value:Awaited<ReturnType<typeof savedNews>>}>();
async function savedNews(key:keyof typeof fetchers) {
  return gxFetchWithCache(key, fetchers[key], hour);
}

async function readNews(key: keyof typeof fetchers) {
  // A cache miss must not cause a provider request in the independent reader.
  if (process.env.VERDICT_SAVED_GX_FEEDS === '1') {
    const hit=saved.get(key);
    if(hit && hit.until>Date.now())return hit.value;
    const value=await savedNews(key);
    const observed=Date.parse(value.fetchedAt??'');
    if(value.source==='cache' && Number.isFinite(observed)) {
      saved.set(key,{until:Math.min(observed+2*hour,Date.now()+60_000),value});
    }
    return value;
  }
  let skipRepeatFetch = false;
  try {
    const result = await boundedHomepageRead(4750, () => cachedNews(key, Math.floor(Date.now() / hour)));
    const age = Date.now() - result.fetchedAt;
    if (age >= 0 && age < 2 * hour) {
      return { data: result.data, source: "data-cache" as const, fetchedAt: new Date(result.fetchedAt).toISOString() };
    }
  } catch (error) {
    skipRepeatFetch = error instanceof NewsProviderUnavailable ||
      (error instanceof Error && error.name === "TimeoutError");
  }

  // The previous durable cache remains the recovery path for stale or missing data.
  const fetcher = skipRepeatFetch ? async () => { throw new NewsProviderUnavailable(); } : fetchers[key];
  return gxFetchWithCache(key, fetcher, hour);
}

const pending = sharePending<Awaited<ReturnType<typeof readNews>>>(2);

export function loadPublicGXNews(key: keyof typeof fetchers) {
  return pending(key, () => readNews(key));
}
