import { pathToFileURL } from 'node:url';

const origin = 'https://www.verdict.games';
const generationHash = /^[a-f0-9]{64}$/;
const gameSlug = /^[a-z0-9-]{1,100}$/;
const propagationWindow = 6 * 60 * 1000;
const popularWindow = 24 * 60 * 60 * 1000;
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
      results.push({ slug, status: response.status, passed, generation: response.headers.get('x-verdict-generation') });
    } catch (error) {
      results.push({ slug, passed: false, failure: error.name });
    }
  }
  return results;
}

function activityState(observed, detail, now) {
  if (detail?.id !== observed.id || detail?.slug !== observed.slug || detail?.steamAppId !== observed.steamAppId) {
    return 'identity-mismatch';
  }
  const rankedAt = Date.parse(observed.playersUpdatedAt);
  const detailAt = Date.parse(detail.playersUpdatedAt);
  if (!(rankedAt <= now && rankedAt >= now - popularWindow && detailAt <= now) ||
      !Number.isSafeInteger(observed.currentPlayers) || observed.currentPlayers <= 0 ||
      !Number.isSafeInteger(detail.currentPlayers) || detail.currentPlayers < 0) return 'invalid-observation';
  if (detailAt < rankedAt) return now - rankedAt > propagationWindow ? 'overdue' : 'propagating';
  if (detailAt === rankedAt && observed.currentPlayers !== detail.currentPlayers) return 'count-mismatch';
  return 'current';
}

export async function checkPublicCatalogueHealth({ now = Date.now(), fetcher = fetch } = {}) {
  const pages = await checkGameRouteHealth({ now, fetcher });
  const sitemap = await fetcher(`${origin}/sitemap-catalogue.xml`, {
    method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8_000),
  });
  const generation = sitemap.headers.get('x-verdict-generation');
  const signed = sitemap.status === 200 && sitemap.headers.get('content-type')?.includes('xml') &&
    generationHash.test(generation ?? '') && pages.every(page => page.passed && page.generation === generation);

  const read = async path => {
    const response = await fetcher(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const body = await response.json();
    return body?.success === true ? body.data : null;
  };
  const popular = await read('/api/search?sort=trending&activity=popular');
  const observed = popular?.items?.[0];
  if (!observed?.id || !gameSlug.test(observed.slug ?? '') || !Number.isSafeInteger(observed.steamAppId) ||
      observed.steamAppId <= 0) {
    return { pages, generation, signed: Boolean(signed), activity: { state: 'no-eligible-observation' } };
  }
  const detail = await read(`/api/games/${observed.slug}`);
  return { pages, generation, signed: Boolean(signed),
    activity: { slug: observed.slug, state: activityState(observed, detail, now) } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await checkPublicCatalogueHealth();
  console.log(JSON.stringify(results));
  if (!results.signed || !['current', 'propagating'].includes(results.activity.state)) process.exitCode = 1;
}
