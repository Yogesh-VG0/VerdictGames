import { randomUUID } from 'node:crypto';

// An epoch changes on reservation, before any source write. Changing this
// binding requires a reviewed build and an empty previous-epoch data cache.
const epoch = 4;
const exclusions = '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
const independent = new Set([
  '/about', '/terms', '/privacy', '/robots.txt', '/manifest.json', '/reset-password',
  '/auth/confirm', '/api/auth/bootstrap', '/api/auth/callback', '/api/auth/check-username', '/api/auth/me',
]);

export async function catalogueAdmission(pathname: string, env: NodeJS.ProcessEnv, send = fetch) {
  // A hosted deployment with missing environment classification must not
  // silently fall through to the local development behavior.
  if (env.VERCEL_ENV !== 'production' && env.VERDICT_VISIBILITY_TRIAL !== '1' &&
      !(env.VERCEL === '1' && !env.VERCEL_ENV)) return null;
  if (independent.has(pathname)) return null;
  const closed = () => new Response('Catalogue verification unavailable', {
    status: 503,
    headers: {
      'Cache-Control': 'private, no-store', 'CDN-Cache-Control': 'no-store',
      'Vercel-CDN-Cache-Control': 'no-store', 'Retry-After': '30',
    },
  });
  const endpoint = env.VERDICT_VISIBILITY_ENDPOINT ?? '';
  const key = env.VERDICT_VISIBILITY_ACCESS ?? '';
  if (endpoint !== 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility'
      || !/^[a-f0-9]{64}$/.test(key)) return closed();
  try {
    const nonce = randomUUID();
    const r = await send(endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'X-Visibility-Challenge': nonce },
      signal: AbortSignal.timeout(2000),
    });
    if (r.status !== 204 || r.headers.get('x-visibility-challenge') !== nonce ||
        r.headers.get('x-visibility-epoch') !== String(epoch) ||
        r.headers.get('x-visibility-exclusions') !== exclusions ||
        r.headers.get('cache-control') !== 'private, no-store' || r.headers.has('set-cookie')) return closed();
    return null;
  } catch {
    return closed();
  }
}
