import { healthFetch } from './health-fetch.mjs';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const canonical = 'https://www.verdict.games';
const routes = ['/', '/search', '/explore', '/calendar', '/sitemap.xml', '/game/valheim'];
const signedRoutes = new Set(['/sitemap.xml', '/game/valheim']);
const minimumCoverageMs = 90 * 60_000;
const minimumCertificateCoverageMs = 150 * 60_000;
const deadline = value => /^\d{13}$/.test(value ?? '') ? Number(value) : null;

const buildDigest = /^[a-f0-9]{64}$/;

export async function countGameLinks(response) {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let html = '';
  try {
    while (reader && html.length < 1500000) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    return new Set(Array.from(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').matchAll(/<a\b[^>]*?\shref="\/game\/([a-z0-9-]+)"/gi), match => match[1])).size;
  } finally { await reader?.cancel(); }
}

export async function inspectPublicPages({ send = healthFetch, clock = Date.now, expectedBuild = '' } = {}) {
  if (expectedBuild && !buildDigest.test(expectedBuild)) throw Error('Expected a SHA-256 application build digest');
  async function probe(path) {
    try {
      const response = await send(canonical + path, {
        method: path === '/' ? 'GET' : 'HEAD',
        headers: { 'User-Agent': 'VerdictGames-PublicHealth/1.0' },
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const pages = deadline(response.headers.get('x-verdict-pages-until'));
      const catalogue = deadline(response.headers.get('x-verdict-catalogue-until'));
      const generation = response.headers.get('x-verdict-generation');
      const build = response.headers.get('x-verdict-application-build');
      let games = 0;
      if (path === '/' && response.status === 200 && response.headers.get('content-type')?.startsWith('text/html')) {
        games = await countGameLinks(response);
      } else await response.body?.cancel();
      return { path, status: response.status, pages, catalogue, generation, build, games };
    } catch {
      return { path, status: 'unreachable', pages: null, catalogue: null, generation: null };
    }
  }

  // A rate-limited gateway cannot yield a green run. Avoid five more calls
  // while still reporting an outage and retrying on the next scheduled run.
  const home = await probe('/');
  if (home.status === 429) {
    return {
      failures: ['homepage HTTP 429, remaining probes skipped'],
      summary: [
        '## Public page availability',
        '',
        `Observed ${new Date(clock()).toISOString()}. Homepage HTTP 429. Check account usage and rate limits.`,
        'Other public routes and deadlines were not checked.',
      ].join('\n'),
    };
  }
  const results = [home, ...await Promise.all(routes.slice(1).map(probe))];

  const { pages: expiry, build } = results[0];
  const signed = results.filter(result => signedRoutes.has(result.path));
  const signedExpiry = signed.every(result => result.catalogue !== null)
    ? Math.min(...signed.map(result => result.catalogue)) : null;
  const observedAt = clock();
  const iso = value => value === null ? 'unavailable' : new Date(value).toISOString();
  const failures = results.filter(result => result.status !== 200).map(result => result.path);
  if (home.status === 200 && !(home.games >= 3)) failures.push('homepage lacks populated game links');
  if (expiry === null || expiry - observedAt < minimumCoverageMs) failures.push('homepage coverage under 90 minutes');
  if (signedExpiry === null || signedExpiry - observedAt < minimumCertificateCoverageMs)
    failures.push('signed catalogue coverage under 150 minutes or unavailable');
  if (signed.some(result => !/^[a-f0-9]{64}$/.test(result.generation ?? '') ||
        result.generation !== signed[0].generation || result.catalogue !== signed[0].catalogue))
    failures.push('signed game and sitemap disagree on generation or certificate expiry');

  if (home.status === 200 && signed[0]?.generation && home.generation !== signed[0].generation)
    failures.push('homepage and sitemap disagree on generation');
  if (expectedBuild && build !== expectedBuild) failures.push('homepage does not identify the expected application build');

  const summary = [
    '## Public page availability',
    '',
    `Observed ${iso(observedAt)}. Prepared pages valid through ${iso(expiry)}. Signed catalogue valid through ${iso(signedExpiry)}.`,
    '',
    `Live application build ${buildDigest.test(build ?? '') ? build : 'unavailable'}.`,
    '',
    '| Route | Status |',
    '| --- | --- |',
    ...results.map(({ path, status }) => `| ${path} | ${status} |`),
  ].join('\n');
  const receipt = !failures.length && buildDigest.test(build ?? '') ?
    { at: observedAt, generation: signed[0].generation, pages: expiry, catalogue: signedExpiry, build, games: home.games } : null;
  return { summary, failures, receipt };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { summary, failures, receipt } = await inspectPublicPages({ expectedBuild: process.env.EXPECTED_APPLICATION_BUILD });
  console.log(summary);
  if (receipt) console.log('Verified public observation ' + JSON.stringify(receipt));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  if (failures.length > 0) {
    console.error(`::error title=Verdict Games availability requires attention::${failures.join(', ')}`);
    process.exitCode = 1;
  }
}
