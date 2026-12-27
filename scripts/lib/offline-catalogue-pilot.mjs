// Local proof only. No external fetch, DNS or remote publication.
// Each pack contains eight exact, unmodified Next response bodies.
import { pilotInterval } from './pilot-window.mjs';
import { createHash } from 'node:crypto';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
const deny = (status) =>
  new Response(null, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'CDN-Cache-Control': 'no-store',
    },
  });
export function pilotGeneration(index, capturedAt, scope) {
  const parts = [catalogueRevision, capturedAt, index];
  if (scope !== undefined) parts.push(scope);
  return digest(JSON.stringify(parts));
}

export function offlineCataloguePilot(input, capturedAt, scope) {
  const INDEX = structuredClone(input);
  const generation = pilotGeneration(INDEX, capturedAt, scope);
  const { startsAt, endsAt: deadline } = pilotInterval(capturedAt, scope);
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (
        url.origin !== 'https://pilot.invalid' ||
        !['GET', 'HEAD'].includes(request.method)
      )
        return deny(404);
      if (!/^\/(game|developers)\/[a-z0-9_-]+$/.test(url.pathname))
        return deny(404);
      const route = INDEX[url.pathname];
      if (
        !Object.hasOwn(INDEX, url.pathname) ||
        !route ||
        withdrawnCatalogueFallback(url.pathname)
      )
        return deny(404);
      if (
        env.GENERATION !== generation ||
        Date.now() < startsAt ||
        Date.now() >= deadline
      )
        return deny(503);
      const h = request.headers;
      if (
        h.has('cookie') ||
        h.has('authorization') ||
        h.has('range') ||
        h.has('next-action')
      )
        return deny(503);
      const history = h.get('x-verdict-history');
      if (
        history !== null &&
        (request.method !== 'HEAD' || !/^[0-9a-f-]{36}$/.test(history))
      )
        return deny(400);
      // A fresh approval for another build must not uncover a saved page.
      // The generation commits to the original capture time and route index.
      if (
        history !== null &&
        h.get('x-verdict-pilot-generation') !== generation
      )
        return deny(503);
      const flight = h.get('rsc') === '1';
      if (h.has('rsc') && !flight) return deny(400);
      const segment = h.get('next-router-segment-prefetch');
      if (segment !== null && !flight) return deny(400);
      if (
        !Array.isArray(route.parts) ||
        !Array.isArray(route.offsets) ||
        !Number.isSafeInteger(route.length) ||
        route.length < 1 ||
        route.length > 2097152 ||
        !/^[a-f0-9]{64}$/.test(route.sha)
      )
        return deny(503);
      const index =
        segment === null ? (flight ? 1 : 0) : route.parts.indexOf(segment);
      if (index < 0 || (segment !== null && index < 2)) return deny(404);
      try {
        let buf;
        if (history === null) {
          const res = await env.ASSETS.fetch(
            'https://pilot.invalid/' + route.sha + '.bin',
            { redirect: 'manual', signal: AbortSignal.timeout(2000) },
          );
          if (
            res.status !== 200 ||
            res.headers.has('set-cookie') ||
            route.length > 2097152 ||
            !res.body
          )
            return deny(503);
          buf = new Uint8Array(route.length);
          const reader = res.body.getReader();
          let used = 0;
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (used + value.length > route.length) {
              await reader.cancel();
              return deny(503);
            }
            buf.set(value, used);
            used += value.length;
          }
          if (used !== route.length || digest(buf) !== route.sha)
            return deny(503);
        }
        // Require an independent, fresh decision after asset I/O, before the first byte.
        const nonce = crypto.randomUUID();
        const check = await env.GATE.fetch('https://gate.invalid/check', {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'x-challenge': nonce,
            'x-generation': env.GENERATION,
            'x-path': url.pathname,
            'x-verdict-revision': catalogueRevision,
          },
          signal: AbortSignal.timeout(1500),
        });
        const until = Number(check.headers.get('x-fresh-until'));
        if (
          !Number.isSafeInteger(until) ||
          until <= Date.now() ||
          until !== deadline ||
          check.headers.get('x-path') !== url.pathname ||
          check.headers.get('x-verdict-revision') !== catalogueRevision ||
          check.status !== 204 ||
          check.headers.get('x-challenge') !== nonce ||
          check.headers.get('x-generation') !== env.GENERATION ||
          check.headers.get('cache-control') !== 'private, no-store' ||
          check.headers.has('set-cookie')
        )
          return deny(503);
        if (history !== null)
          return new Response(null, {
            status: 204,
            headers: {
              'Cache-Control': 'private, no-store',
              'CDN-Cache-Control': 'no-store',
              'X-Verdict-History': history,
              'X-Verdict-Revision': catalogueRevision,
              'X-Verdict-Pilot-Generation': generation,
            },
          });
        const start = route.offsets[index],
          end = route.offsets[index + 1];
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          !(start >= 0 && start < end && end <= buf.byteLength)
        )
          return deny(503);
        return new Response(
          request.method === 'HEAD' ? null : buf.slice(start, end),
          {
            headers: {
              'Content-Type': flight
                ? 'text/x-component'
                : 'text/html; charset=utf-8',
              // The browser can read its own navigation timing entry.
              // Preserve the audited document bytes and avoid a second read.
              ...(!flight && { 'Server-Timing': `verdict-pilot;desc="${generation}"` }),
              'Cache-Control': 'private, no-store',
              'CDN-Cache-Control': 'no-store',
              Vary: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url',
              'X-Content-Type-Options': 'nosniff',
              'X-Robots-Tag': 'noindex',
            },
          },
        );
      } catch {
        return deny(503);
      }
    },
  };
}
