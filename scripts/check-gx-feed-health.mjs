import { healthFetch } from './health-fetch.mjs';
import { pathToFileURL } from 'node:url';

const hour = 60 * 60_000;
const maxClockSkewMs = 2_000;
const origin = 'https://www.verdict.games';
const feeds = [
  { path: '/api/gx/news/feed', kind: 'news', sources: ['provider-refresh', 'data-cache-path'] },
  { path: '/api/gx/news/popular', kind: 'news', sources: ['provider-refresh', 'data-cache-path'] },
  { path: '/api/gx/deals', kind: 'deals', sources: ['provider-refresh', 'durable-cache'] },
];

export function checkGXFeedHealth({ fetcher = healthFetch, clock = Date.now } = {}) {
  return Promise.all(feeds.map(async ({ path, kind, sources }) => {
    try {
      const response = await fetcher(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
      if (!response.ok) {
        await response.body?.cancel();
        return { path, status: response.status, state: 'unavailable' };
      }
      const source = response.headers.get(`x-verdict-${kind}-source`);
      const fetchedAt = response.headers.get(`x-verdict-${kind}-fetched-at`);
      const body = await response.json();
      const age = clock() - Date.parse(fetchedAt);
      const validFeed = body?.success === true && Array.isArray(body.data) && body.data.every(
        item => item && (kind === 'news' ? Number.isSafeInteger(item.id) : typeof item.id === 'string') &&
          typeof item.title === 'string',
      );
      const state = !validFeed ? 'invalid-feed' : !(age >= -maxClockSkewMs) ? 'unknown-freshness' :
        age >= hour || !sources.includes(source) ? 'degraded' : 'current';
      return { path, state, source, fetchedAt, items: validFeed ? body.data.length : null };
    } catch {
      return { path, state: 'unavailable' };
    }
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await checkGXFeedHealth();
  console.log(JSON.stringify(results));
  if (results.some(({ state }) => state !== 'current')) process.exitCode = 1;
}
