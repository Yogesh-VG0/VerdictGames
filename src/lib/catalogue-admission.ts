import { epoch, visibilityExclusions } from './catalogue-revision.mjs';
export { visibilityExclusions };
const independent = new Set([
  '/about', '/terms', '/privacy', '/robots.txt', '/manifest.json', '/reset-password',
  '/auth/confirm', '/api/auth/bootstrap', '/api/auth/callback', '/api/auth/check-username', '/api/auth/me',
]);

// Only fixed categories enter the runtime log. Never retain request data,
// approvals or upstream errors. Suppress repeats for one minute per isolate.
type Failure = 'configuration' | 'deadline' | 'transport' | 'upstream' | 'proof';
const lastWarning = new Map<Failure,number>();

export async function catalogueAdmission(pathname: string, env: NodeJS.ProcessEnv, send = fetch) {
  // A hosted deployment with missing environment classification must not
  // silently fall through to the local development behavior.
  if (!env.VERCEL_ENV && env.VERDICT_VISIBILITY_TRIAL !== '1' && env.VERCEL !== '1') return null;
  if (independent.has(pathname)) return null;
  const closed = (reason: Failure) => {
    if (env.VERCEL_ENV === 'production') {
      const now = performance.now();
      if (now - (lastWarning.get(reason) ?? -Infinity) >= 60000) {
        lastWarning.set(reason, now);
        try { console.warn('Catalogue admission unavailable', reason); } catch { /* Still deny the request. */ }
      }
    }
    return new Response('Catalogue verification unavailable', {
      status: 503,
      headers: {
        'Cache-Control': 'private, no-store', 'CDN-Cache-Control': 'no-store',
        'Vercel-CDN-Cache-Control': 'no-store', 'Retry-After': '30',
      },
    });
  };
  const endpoint = env.VERDICT_VISIBILITY_ENDPOINT ?? '';
  const key = env.VERDICT_VISIBILITY_ACCESS ?? '';
  if (endpoint !== 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility'
      || !/^[a-f0-9]{64}$/.test(key)) return closed('configuration');
  let signal: AbortSignal | undefined;
  try {
    const nonce = crypto.randomUUID();
    signal = AbortSignal.timeout(2000);
    const r = await send(endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'X-Visibility-Challenge': nonce },
      signal,
    });
    if (signal.aborted) return closed('deadline');
    if (r.status !== 204) return closed('upstream');
    if (r.headers.get('x-visibility-challenge') !== nonce ||
        r.headers.get('x-visibility-epoch') !== String(epoch) ||
        r.headers.get('x-visibility-exclusions') !== visibilityExclusions ||
        r.headers.get('cache-control') !== 'private, no-store' || r.headers.has('set-cookie')) return closed('proof');
    return null;
  } catch {
    return closed(signal?.aborted ? 'deadline' : 'transport');
  }
}
