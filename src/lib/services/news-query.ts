import { getGXNewsSnapshot } from '@/lib/api';
import { cleanNews } from '@/lib/utils/news-feed';

export const newsQuery = {
  queryKey: ['gx-news', 'en-US', 'v2'] as const,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const results = await Promise.allSettled([
      getGXNewsSnapshot('popular', signal),
      getGXNewsSnapshot('feed', signal),
    ]);
    const available = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (!available.length) throw new Error('Gaming news is temporarily unavailable.');
    const timestamps = available.flatMap(result =>
      result.fetchedAt !== null && result.fetchedAt <= Date.now() ? [result.fetchedAt] : []);
    return {
      articles: cleanNews(available.flatMap(result => result.articles)),
      checkedAt: timestamps.length === available.length ? Math.min(...timestamps) : null,
      saved: available.some(result => result.saved ||
        (result.fetchedAt !== null && Date.now() - result.fetchedAt >= 3_600_000)),
      partial: available.length < results.length,
    };
  },
  staleTime: 5 * 60_000,
  retry: false,
};
