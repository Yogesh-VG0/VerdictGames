import { healthFetch } from './health-fetch.mjs';
import {countGameLinks} from './check-public-pages-health.mjs';
import {pathToFileURL} from 'node:url';

const origin = 'https://www.verdict.games';

export async function observeVercel({chunk, policy, expectedBuild, send = healthFetch, clock = Date.now}) {
  if (!/^[a-zA-Z0-9_-]{8,80}\.js$/.test(chunk) || policy || expectedBuild)
    throw Error('Invalid origin pin or concurrent Cloudflare renewal configuration');
  const result = {chunk, at:clock()};
  for (const path of ['/', '/game/palworld', '/api/auth/me']) {
    const response = await send(origin + path, {
      redirect:'manual', signal:AbortSignal.timeout(12000),
      headers:{'User-Agent':'VerdictGames-Health/1.0'},
    });
    const h = response.headers;
    if (!h.has('x-vercel-id') || h.has('set-cookie') || h.has('x-verdict-generation'))
      throw Error('Unexpected provider or cookie at ' + path);
    if (path === '/api/auth/me') {
      const cache = h.get('cache-control') || '';
      if (response.status !== 401 || !cache.includes('private') || !cache.includes('no-store') ||
          ['HIT','STALE'].includes(h.get('x-vercel-cache')) || (await response.json()).data)
        throw Error('Anonymous account denial failed');
      result.denied = true;
      continue;
    }
    if (response.status !== 200 || !h.get('content-type')?.includes('text/html') ||
        /noindex/i.test(h.get('x-robots-tag') || '')) throw Error('Invalid public page at ' + path);
    const body = await response.text();
    if (!body.includes('</html>')) throw Error('Incomplete page at ' + path);
    if (path !== '/') {
      if (!/<title>[^<]*Palworld/i.test(body)) throw Error('Wrong detail identity');
      result.detail = true;
      continue;
    }
    result.games = await countGameLinks(new Response(body));
    const age = h.get('age');
    result.edge = h.get('x-vercel-cache');
    if (!body.includes('src="/_next/static/immutable/chunks/' + chunk + '"') || result.games < 30 ||
        !['HIT','MISS','PRERENDER','STALE'].includes(result.edge) || !/^\d{1,9}$/.test(age || ''))
      throw Error('Unexpected Home assets, cache or population');
    result.age = Number(age);
    // A delayed refresh is a monitoring failure only. Never expire public content here.
    if (result.age > 3600) throw Error('Home regeneration overdue');
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sample = await observeVercel({chunk:process.env.VERDICT_VERCEL_HOME_CHUNK,
      policy:process.env.CATALOGUE_PAIR_POLICY_ENABLED, expectedBuild:process.env.EXPECTED_APPLICATION_BUILD});
    console.log('Verified Vercel observation ' + JSON.stringify(sample));
  } catch {
    console.error('::error::Vercel delivery failed. Inspect provider, asset, Home, game and session receipts.');
    process.exitCode = 1;
  }
}
