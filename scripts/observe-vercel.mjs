import { healthFetch } from './health-fetch.mjs';
import {countGameLinks} from './check-public-pages-health.mjs';
import {pathToFileURL} from 'node:url';

const origin = 'https://www.verdict.games';

// Only expose labels created here. Fetch exceptions and response bodies can
// contain third-party text, request identifiers or sensitive headers.
class DeliveryError extends Error {}
export function deliveryFailure(error) {
  return error instanceof DeliveryError ? error.message : 'unclassified';
}

export async function observeVercel({chunk, policy, expectedBuild, send = healthFetch, clock = Date.now, confirmStale}) {
  if (!/^[a-zA-Z0-9_-]{8,80}\.js$/.test(chunk) || policy || expectedBuild)
    throw new DeliveryError('Invalid origin pin or conflicting configuration');
  const result = {chunk, at:clock()};
  for (const path of ['/', '/game/palworld', '/api/auth/me']) {
    const name = path === '/' ? 'home' : path === '/api/auth/me' ? 'anonymous' : 'detail';
    const fail = reason => { throw new DeliveryError(name + ' ' + reason); };
    const signal = AbortSignal.timeout(12000);
    let response;
    try {
      response = await send(origin + path, {
        redirect:'manual', signal, headers:{'User-Agent':'VerdictGames-Health/1.0'},
      });
    } catch {
      fail(signal.aborted ? 'timeout' : 'transport');
    }
    const h = response.headers;
    if (!h.has('x-vercel-id') || h.has('set-cookie') || h.has('x-verdict-generation'))
      fail('provider or cookie');
    if (response.status !== (name === 'anonymous' ? 401 : 200))
      fail(Number.isInteger(response.status) ? 'HTTP ' + response.status : 'status');
    if (name === 'anonymous') {
      const cache = (h.get('cache-control') || '').toLowerCase().split(',').map(value => value.trim());
      if (!cache.includes('private') || !cache.includes('no-store') || cache.includes('public') ||
          ['HIT','STALE'].includes(h.get('x-vercel-cache'))) fail('cache policy');
      let denial;
      try { denial = await response.json(); } catch { fail('denial body'); }
      if (denial?.success !== false || 'data' in denial) fail('denial body');
      result.denied = true;
      continue;
    }
    if (!h.get('content-type')?.includes('text/html') || /noindex/i.test(h.get('x-robots-tag') || ''))
      fail('content or indexing');
    let body;
    try { body = await response.text(); } catch { fail(signal.aborted ? 'timeout' : 'body read'); }
    if (!body.includes('</html>')) fail('incomplete HTML');
    if (path !== '/') {
      if (!/<title>[^<]*Palworld/i.test(body)) fail('identity');
      result.detail = true;
      continue;
    }
    result.games = await countGameLinks(new Response(body));
    const age = h.get('age');
    result.edge = h.get('x-vercel-cache');
    if (!body.includes('src="/_next/static/immutable/chunks/' + chunk + '"')) fail('asset pin');
    if (result.games < 30) fail('population');
    if (!['HIT','MISS','PRERENDER','STALE'].includes(result.edge) || !/^\d{1,9}$/.test(age || ''))
      fail('cache metadata');
    result.age = Number(age);
    // A delayed refresh is a monitoring failure only. Never expire public content here.
    if (result.age > 3600) {
      if (result.edge !== 'STALE' || !confirmStale) fail('regeneration');
      // The first stale read starts background regeneration. Revalidate the
      // whole response once, before any detail or auth probes. Writers never retry.
      await confirmStale();
      return observeVercel({chunk, policy, expectedBuild, send, clock});
    }
  }
  return result;
}

// Keep the controller workflow byte-identical to the deployed writer pin.
// Only the redundant CLI invocation is retired. Imported writer gates still run.
export function duplicateDeliveryProbe(env) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === 'public-expiry' &&
    env.GITHUB_WORKFLOW_REF === 'Yogesh-VG0/VerdictGames/.github/workflows/scheduled-maintenance.yml@refs/heads/main' &&
    /^[a-zA-Z0-9_-]{8,80}\.js$/.test(env.VERDICT_VERCEL_HOME_CHUNK) &&
    !env.CATALOGUE_PAIR_POLICY_ENABLED && !env.EXPECTED_APPLICATION_BUILD;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (duplicateDeliveryProbe(process.env)) {
    console.log('Delivery monitoring handled by public-page-health.yml');
  } else try {
    const sample = await observeVercel({chunk:process.env.VERDICT_VERCEL_HOME_CHUNK,
      policy:process.env.CATALOGUE_PAIR_POLICY_ENABLED, expectedBuild:process.env.EXPECTED_APPLICATION_BUILD});
    console.log('Verified Vercel observation ' + JSON.stringify(sample));
  } catch (error) {
    console.error('::error::Vercel delivery failed during ' + deliveryFailure(error));

    process.exitCode = 1;
  }
}
