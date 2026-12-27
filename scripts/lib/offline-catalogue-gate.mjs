// Offline service-binding adapter. The serving Worker cannot select the
// publication or read the credential. There is no network fallback.
import { pilotInterval } from './pilot-window.mjs';
import { catalogueAdmission } from '../../src/lib/catalogue-admission.ts';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';

const closed = () =>
  new Response(null, {
    status: 503,
    headers: { 'cache-control': 'private, no-store' },
  });

// A service binding may ignore cancellation while waiting on D1. Stop
// waiting for approval at the caller's deadline, even if that read continues.
async function sendChallenge(ledger, endpoint, {signal,method,headers}) {
  signal.throwIfAborted();
  let abort;
  const timeout=new Promise((_,reject)=>{
    abort=()=>reject(Error('Ledger deadline exceeded'));
    signal.addEventListener('abort',abort,{once:true});
  });
  try {
    return await Promise.race([timeout,ledger.fetch(endpoint,{method,headers,signal,redirect:'manual'})]);
  } finally {
    signal.removeEventListener('abort',abort);
  }
}

export function offlinePublicationGate(publication) {
  const { generation, capturedAt, paths } = publication;
  const bounded = 'startsAt' in publication || 'endsAt' in publication;
  const { startsAt, endsAt: deadline } = pilotInterval(capturedAt, bounded ? publication : undefined);
  if (
    typeof generation !== 'string' || !/^[a-f0-9]{64}$/.test(generation) ||
    !Array.isArray(paths) ||
    paths.length < 1 ||
    paths.length > 14 ||
    new Set(paths).size !== paths.length ||
    paths.some(
      (path) =>
        typeof path !== 'string' ||
        !/^\/(game|developers)\/[a-z0-9_-]{1,150}$/.test(path) ||
        withdrawnCatalogueFallback(path),
    )
  )
    throw Error('Invalid pilot publication');
  const allowed = new Set(paths);
  return {
    async fetch(request, env) {
      try {
        const h = request.headers;
        const nonce = h.get('x-challenge');
        const path = h.get('x-path');
        if (
          request.url !== 'https://gate.invalid/check' ||
          request.method !== 'POST' ||
          h.has('authorization') ||
          h.has('cookie') ||
          h.has('transfer-encoding') ||
          (h.has('content-length') && h.get('content-length') !== '0') ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(nonce ?? '') ||
          !allowed.has(path) ||
          h.get('x-generation') !== generation ||
          h.get('x-verdict-revision') !== catalogueRevision ||
          Date.now() < startsAt ||
          Date.now() >= deadline ||
          !env.LEDGER
        )
          return closed();
        if (
          request.body &&
          (h.get('content-length') !== '0' ||
            !(await request.body.getReader().read()).done)
        )
          return closed();

        // Use the same origin, primary ledger, challenge and exclusion checks
        // as Next. Explicitly select hosted behavior, including missing secrets.
        const denied = await catalogueAdmission(
          path,
          {
            VERCEL: '1',
            VERDICT_VISIBILITY_ENDPOINT: env.VERDICT_VISIBILITY_ENDPOINT,
            VERDICT_VISIBILITY_ACCESS: env.VERDICT_VISIBILITY_ACCESS,
          },
          (endpoint, options) => sendChallenge(env.LEDGER,endpoint,options),
        );
        if (denied !== null || Date.now() < startsAt || Date.now() >= deadline) return closed();
        return new Response(null, {
          status: 204,
          headers: {
            'cache-control': 'private, no-store',
            'x-challenge': nonce,
            'x-generation': generation,
            'x-path': path,
            'x-verdict-revision': catalogueRevision,
            'x-fresh-until': String(deadline),
          },
        });
      } catch {
        return closed();
      }
    },
  };
}
