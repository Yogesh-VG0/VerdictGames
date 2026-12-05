import { pathToFileURL } from 'node:url';

const origin = 'https://www.verdict.games';
const rotation = [
  ['valheim', 'the-finals', '1080-snowboarding'],
  ['counter-strike-2', 'rayman-legends-retold', '10000000'],
  ['rust', 'ball-x-pit', 'atomic-heart-blood-on-crystal'],
  ['infinity-nikki', 'pillars-of-eternity-ii-deadfire', 'broforce'],
];

export async function checkGameRouteHealth({ now = Date.now(), fetcher = fetch } = {}) {
  const slugs = rotation[Math.floor(now / 86_400_000) % rotation.length];
  const results = [];
  for (const slug of slugs) {
    const url = `${origin}/game/${slug}`;
    try {
      const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
      if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
        await response.body?.cancel();
        results.push({ slug, status: response.status, passed: false });
        continue;
      }
      const html = await response.text();
      const passed = html.includes(`rel="canonical" href="${url}"`) && /<main[\s>]/i.test(html)
        && !/data-next-error-hint="1"|<h[12][^>]*>Game (?:Not Found|details are temporarily unavailable)</i.test(html);
      results.push({ slug, status: response.status, passed });
    } catch (error) {
      results.push({ slug, passed: false, failure: error.name });
    }
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await checkGameRouteHealth();
  console.log(JSON.stringify(results));
  if (results.some(result => !result.passed)) process.exitCode = 1;
}
