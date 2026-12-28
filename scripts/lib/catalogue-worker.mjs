import { createHash } from 'node:crypto';
import { catalogueAdmission } from '../../src/lib/catalogue-admission.ts';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { catalogueRouter } from './catalogue-router.mjs';
import { decodeCatalogueRoute } from './catalogue-row.mjs';

const endpoint =
  'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';
const noStore = { 'cache-control': 'private, no-store', 'cdn-cache-control': 'no-store' };
const deny = () => new Response(null, { status: 503, headers: noStore });

async function boundedBytes(body, length) {
  let buf;
  // Workerd returns a short view only at EOF. One sentinel byte
  // detects oversized packs without buffering untrusted excess.
  if (typeof globalThis.ReadableStreamBYOBReader?.prototype?.readAtLeast === 'function') {
    const reader = body.getReader({ mode: 'byob' });
    const capacity = length + 1;
    const { value } = await reader.readAtLeast(capacity, new Uint8Array(capacity));
    if (value?.byteLength !== length) {
      await reader.cancel();
      throw Error('Invalid pack length');
    }
    buf = value;
  } else {
    buf = new Uint8Array(length);
    const reader = body.getReader();
    let used = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.length > length) {
        await reader.cancel();
        throw Error('Invalid pack length');
      }
      buf.set(value, used);
      used += value.length;
    }
    if (used !== length) throw Error('Invalid pack length');
  }
  return buf;
}

// A service binding may ignore cancellation while waiting on D1. Stop
// waiting for approval at the caller's deadline, even if that read continues.
async function sendChallenge(ledger, endpoint, { signal, method, headers }) {
  signal.throwIfAborted();
  let abort;
  const timeout = new Promise((_, reject) => {
    abort = () => reject(Error('Ledger deadline exceeded'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([
      timeout,
      ledger.fetch(endpoint, { method, headers, signal, redirect: 'manual' }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Same-zone fetch is deliberately injected only by the deployment entry point.
// No network fallback is available to the ledger or the pack reader.
export function createCatalogueWorker(
  { table, parts, capturedAt, generation, deployment, revision, security },
  dynamic,
) {
  const expires = capturedAt + 6 * 60 * 60 * 1000;
  if (
    !Number.isSafeInteger(capturedAt) ||
    capturedAt <= 0 ||
    revision !== catalogueRevision ||
    !Array.isArray(parts) ||
    !table ||
    Array.isArray(table)
  )
    throw Error('Invalid catalogue release');

  const pilot = {
    async fetch(req, env) {
      const url = new URL(req.url);
      const path = url.pathname;
      const picker = url.search === '?picker';
      if (
        !/^\/(game|developers)\/[a-z0-9_-]{1,150}$/.test(path) ||
        !Object.hasOwn(table, path) ||
        withdrawnCatalogueFallback(path) ||
        Date.now() < capturedAt ||
        Date.now() >= expires ||
        !env.LEDGER
      )
        return deny();
      const history = req.headers.get('x-verdict-history');
      const flight = req.headers.has('rsc');
      let bytes;
      if (history !== null) {
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(history)) return deny();
      } else {
        const route = decodeCatalogueRoute(table[path], parts);
        const segment = req.headers.get('next-router-segment-prefetch');
        const i = picker ? 8 : segment === null ? (flight ? 1 : 0) : route.parts.indexOf(segment);
        if (
          (segment !== null && (!flight || i < 2)) ||
          (picker ? flight || segment !== null || route.parts[8] !== 'picker' : i >= 8) ||
          !/^[a-f0-9]{64}$/.test(route.sha) ||
          !Number.isSafeInteger(route.length) ||
          route.length < 1 ||
          route.length > 2097152
        )
          return deny();
        const start = route.offsets[i],
          end = route.offsets[i + 1];
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          start >= end ||
          end > route.length
        )
          return deny();
        const res = await env.ASSETS.fetch('https://pilot.invalid/' + route.sha + '.bin', {
          redirect: 'manual',
          signal: AbortSignal.timeout(2000),
        });
        if (
          res.status !== 200 ||
          !res.body ||
          res.headers.has('set-cookie') ||
          res.headers.has('location') ||
          res.headers.has('content-encoding')
        )
          return deny();
        const pack = await boundedBytes(res.body, route.length);
        if (createHash('sha256').update(pack).digest('hex') !== route.sha) return deny();
        bytes = pack.subarray(start, end);
        if (bytes[0] !== 31 || bytes[1] !== 139) return deny();
      }

      // Check the real primary ledger after I/O, before returning any bytes.
      const deadline = AbortSignal.timeout(1500);
      const denied = await catalogueAdmission(
        path,
        {
          VERCEL: '1',
          VERDICT_VISIBILITY_ENDPOINT: endpoint,
          VERDICT_VISIBILITY_ACCESS: env.VERDICT_VISIBILITY_ACCESS,
        },
        (url, options) => sendChallenge(env.LEDGER, url, { ...options, signal: deadline }),
      );
      if (denied || deadline.aborted || Date.now() < capturedAt || Date.now() >= expires) return deny();
      if (history !== null)
        return new Response(null, {
          status: 204,
          headers: {
            ...noStore,
            'x-verdict-history': history,
            'x-verdict-revision': revision,
            'x-verdict-pilot-generation': generation,
          },
        });
      return new Response(bytes, {
        encodeBody: 'manual',
        headers: {
          ...noStore,
          'content-encoding': 'gzip',
          'x-robots-tag': 'noindex',
          'content-type': flight ? 'text/x-component' : 'text/html; charset=utf-8',
          ...(!flight && { 'server-timing': 'verdict-pilot;desc="' + generation + '"' }),
          vary: 'Accept-Encoding, RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url',
        },
      });
    },
  };
  return {
    fetch: catalogueRouter({
      origin: 'https://www.verdict.games',
      routes: table,
      hasPicker: path => decodeCatalogueRoute(table[path], parts).parts[8] === 'picker',
      generation,
      expires,
      pilot,
      dynamic,
      security,
      deployment,
    }),
  };
}
