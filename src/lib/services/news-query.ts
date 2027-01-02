import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getGXNewsSnapshot } from '@/lib/api';
import { cleanNews } from '@/lib/utils/news-feed';

type Snapshot = Awaited<ReturnType<typeof getGXNewsSnapshot>>;

function useFeed(feed: 'feed' | 'popular') {
  return useQuery({
    queryKey: ['gx-news', 'en-US', 'v3', feed],
    queryFn: ({ signal }) => getGXNewsSnapshot(feed, signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function combineNews(popular: Snapshot | undefined, feed: Snapshot | undefined, failed: boolean) {
  const available = [popular?.latestFallback && feed ? undefined : popular, feed]
    .filter((item): item is Snapshot => !!item);
  if (!available.length) return undefined;
  const now = Date.now();
  const timestamps = available.flatMap(result =>
    result.fetchedAt !== null && result.fetchedAt <= now ? [result.fetchedAt] : []);
  return {
    articles: cleanNews(available.flatMap(result => result.articles)),
    checkedAt: timestamps.length === available.length ? Math.min(...timestamps) : null,
    saved: available.some(result => result.saved ||
      (result.fetchedAt !== null && now - result.fetchedAt >= 3_600_000)),
    partial: failed || popular?.latestFallback === true,
  };
}

export function useNews() {
  const popular = useFeed('popular');
  const feed = useFeed('feed');
  const failed = popular.isError || feed.isError;
  const data = useMemo(() => combineNews(popular.data, feed.data, failed),
    [popular.data, feed.data, failed]);
  return {
    data,
    isLoading: !data && (popular.isPending || feed.isPending),
    isError: popular.isError && feed.isError,
    refetch: () => {
      if (popular.isError) void popular.refetch();
      if (feed.isError) void feed.refetch();
    },
  };
}
