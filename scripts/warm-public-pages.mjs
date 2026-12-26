// Public pages refresh after a visit. On a quiet day that leaves the first
// visitor with an old copy, so the hourly job makes the visit instead.
// Read-only and anonymous. A failure here is reported by page health.
import { pathToFileURL } from 'node:url';

import { hourlyPlayersCron, matchesSlot, parseUtcMinute, slots } from '../ops/maintenance-cron/slots.mjs';

const origin = 'https://www.verdict.games';
export const warmPaths = ['/', '/search', '/explore', '/explore?sort=upcoming', '/calendar', '/api/calendar', '/sitemap.xml'];

// Select fixed paths from the claimed UTC slot, never from caller URLs.
// Keep manual checks comprehensive. Unrecognized scheduled inputs fail closed.
export function scheduledPaths(slot) {
  if (slot === undefined) return warmPaths;
  const at = parseUtcMinute(slot);
  if (!Number.isFinite(at)) throw new Error('Invalid public warmup slot');
  const hasJob = job => Object.entries(slots).some(([cron, [name]]) => name === job && matchesSlot(cron, at));
  if (hasJob('refresh-upcoming-snapshot')) return warmPaths;
  const trending = hasJob('refresh-trending');
  if (!trending && !matchesSlot(hourlyPlayersCron, at)) throw new Error('Unexpected public warmup job');

  // Discovery rotates every six hours. Keep the first player slot after
  // trending as a retry, including when follow-up scheduling is disabled.
  const hour = new Date(at).getUTCHours();
  const discovery = trending || hour % 6 <= 1 || hour === 8 || hour === 14;
  // The sitemap rotates 3.5 hours later. Retry once in the following hour.
  // Upcoming turns above also cover admission outside the window boundary.
  const sitemap = hour % 6 >= 4;
  return warmPaths.filter(path => {
    if (path === '/') return true;
    if (path === '/sitemap.xml') return sitemap;
    // The page already reads this month. Exercise the standalone API on feed turns.
    if (path === '/api/calendar') return false;
    return discovery;
  });
}

export async function warmPublicPages(send = fetch, slot) {
  const results = [];
  for (const path of scheduledPaths(slot)) {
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
  const results = await warmPublicPages(fetch, process.env.AUTOMATIC_SLOT);
  console.log(JSON.stringify(results));
  if (results.some(row => row.status !== 200)) console.log('::warning title=Page refresh incomplete::Some public pages did not refresh.');
}
