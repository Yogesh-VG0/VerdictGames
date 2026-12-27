// Public pages refresh after a visit. On a quiet day that leaves the first
// visitor with an old copy, so the hourly job makes the visit instead.
// Read-only and anonymous. A failure here is reported by page health.
import { pathToFileURL } from 'node:url';

const origin = 'https://www.verdict.games';
export const warmPaths = ['/', '/search', '/explore', '/explore?sort=upcoming', '/calendar', '/api/calendar', '/sitemap.xml'];

export async function warmPublicPages(send = fetch, job = 'refresh-trending') {
  const results = [];
  // A player sample only changes the public home rail. Never turn an
  // unknown scheduler input into an unbounded URL or a full refresh.
  const paths = job === 'refresh-player-counts' ? ['/']
    : ['refresh-upcoming-snapshot', 'refresh-trending'].includes(job) ? warmPaths : [];
  for (const path of paths) {
    const started = performance.now();
    try {
      const response = await send(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(path === '/sitemap.xml' ? 40_000 : 15_000),
        headers: { 'User-Agent': 'VerdictGames-Health/1.0' } });
      await response.arrayBuffer();
      results.push({ path, status: response.status, ms: Math.round(performance.now() - started), cache: response.headers.get('x-vercel-cache') });
      if (response.status === 429) break;
    } catch (error) {
      results.push({ path, failure: error.name, ms: Math.round(performance.now() - started) });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await warmPublicPages(fetch, process.env.PUBLIC_REFRESH_JOB ?? '');
  console.log(JSON.stringify(results));
  if (results.some(row => row.status !== 200)) console.log('::warning title=Page refresh incomplete::Some public pages did not refresh.');
}
