import { randomUUID } from 'node:crypto';

import { epoch, visibilityExclusions } from './catalogue-revision.mjs';
export { visibilityExclusions };
const independent = new Set([
  '/about', '/terms', '/privacy', '/robots.txt', '/manifest.json', '/reset-password',
  '/auth/confirm', '/api/auth/bootstrap', '/api/auth/callback', '/api/auth/check-username', '/api/auth/me',
]);

export async function catalogueAdmission(pathname: string, env: NodeJS.ProcessEnv, send = fetch) {
  // A hosted deployment with missing environment classification must not
  // silently fall through to the local development behavior.
  if (!env.VERCEL_ENV && env.VERDICT_VISIBILITY_TRIAL !== '1' && env.VERCEL !== '1') return null;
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
    const signal = AbortSignal.timeout(2000);
    const r = await send(endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'X-Visibility-Challenge': nonce },
      signal,
    });
    // An in-process service binding can finish even after cancellation.
    if (signal.aborted || r.status !== 204 || r.headers.get('x-visibility-challenge') !== nonce ||
        r.headers.get('x-visibility-epoch') !== String(epoch) ||
        r.headers.get('x-visibility-exclusions') !== visibilityExclusions ||
        r.headers.get('cache-control') !== 'private, no-store' || r.headers.has('set-cookie')) return closed();
    return null;
  } catch {
    return closed();
  }
}
