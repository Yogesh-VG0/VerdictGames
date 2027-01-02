import { healthFetch } from './health-fetch.mjs';
// Keep the first visit after a successful refresh bounded to affected surfaces.
import { pathToFileURL } from 'node:url';

const origin = 'https://www.verdict.games';
// Explore is force-dynamic. Rendering it after each refresh cannot warm its HTML.
const upcomingPaths = ['/', '/calendar', '/sitemap.xml'];

export async function warmPublicPages(send = healthFetch, job, completed, { documentOnly = false } = {}) {
  const results = [];
  if (!job || job !== completed) return results;
  const paths = job === 'refresh-upcoming-snapshot' ? upcomingPaths
    : ['refresh-player-counts', 'refresh-trending'].includes(job) ? ['/'] : [];
  // A scheduled discovery refresh should never request the dynamic Calendar
  // or serialize the entire sitemap. Both remain covered by public-page health.
  for (const path of paths) {
    if (documentOnly && path !== '/') continue;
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
  const results = await warmPublicPages(healthFetch, process.env.PUBLIC_REFRESH_JOB, process.env.VERDICT_COMPLETED_REFRESH, { documentOnly: true });
  console.log(JSON.stringify(results));
  if (results.some(row => row.status !== 200)) console.log('::warning title=Page refresh incomplete::Some public pages did not refresh.');
}
