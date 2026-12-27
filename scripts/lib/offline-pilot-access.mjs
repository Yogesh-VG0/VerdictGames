import { pilotInterval } from './pilot-window.mjs';
import { createHash } from 'node:crypto';
import { offlineCataloguePilot, pilotGeneration } from './offline-catalogue-pilot.mjs';

const types = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff2: 'font/woff2',
  ico: 'image/x-icon',
  png: 'image/png',
};
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};
const deny = (status) => new Response(null, { status, headers: privateHeaders });

// Local workerd proof only. Run Worker first for ALL paths, including chunks.
// ctx.access is platform-supplied. Neither a cookie nor an assertion header
// proves admission. Keep the existing catalogue and withdrawal gates intact.
// Local simulation of one restricted workers.dev endpoint. No wildcard,
// version preview, user-selected host or public Verdict domain is accepted.
// The ledger must receive an independently reviewed copy of this receipt.
function accessScope({ index, capturedAt, audience, files, window }) {
  if (typeof audience !== 'string' || !/^[a-f0-9]{64}$/.test(audience))
    throw Error('Missing pilot Access audience');
  const paths = Object.keys(index);
  if (window === undefined) return undefined;
  const { origin } = window;
  const { startsAt, endsAt } = pilotInterval(capturedAt, window);
  if (typeof origin !== 'string' ||
      !/^https:\/\/verdictgames-catalogue-pilot\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(origin) ||
      paths.length < 1 || paths.length > 14)
    throw Error('Invalid pilot window');
  return { origin, audience, startsAt, endsAt, files };
}

export function pilotWindowReceipt(input) {
  const { index, capturedAt } = input;
  const scope = accessScope(input);
  if (!scope) throw Error('Missing pilot window');
  return {
    generation: pilotGeneration(index, capturedAt, scope),
    paths: Object.keys(index), capturedAt, startsAt: scope.startsAt, endsAt: scope.endsAt,
  };
}

// Access can set a per-application CSRF cookie and an optional binding
// alongside the browser token. Never authenticate from these strings.
// Drop them at the boundary, and reject unknown or ambiguous credentials.
function accessCookiesOnly(raw) {
  if (raw === null) return true;
  if (!raw || raw.length > 8192) return false;
  const seen = new Set();
  for (const field of raw.split(';', 4)) {
    const part = field.trim();
    const equals = part.indexOf('=');
    if (equals <= 0) return false;
    const name = part.slice(0, equals);
    const value = part.slice(equals + 1);
    if (seen.has(name)) return false;
    if (name === 'CF_Authorization') {
      if (!/^[a-zA-Z0-9_.-]+$/.test(value)) return false;
    } else if ((name !== 'CF_AppSession' && name !== 'CF_Binding') ||
        !/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]+$/.test(value)) return false;
    seen.add(name);
  }
  return seen.has('CF_Authorization');
}

export function offlinePilotAccess(input) {
  const { index, capturedAt, audience, files } = input;
  const scope = accessScope(input);
  const generation = pilotGeneration(index, capturedAt, scope);
  const origin = scope?.origin ?? 'https://pilot.invalid';
  const { startsAt, endsAt } = pilotInterval(capturedAt, scope);
  const catalogue = offlineCataloguePilot(index, capturedAt, scope);
  const assets = structuredClone(files);
  const expired = () => Date.now() < startsAt || Date.now() >= endsAt;
  return {
    async fetch(request, env, ctx) {
      if (ctx?.access?.aud !== audience) return deny(403);
      const url = new URL(request.url);
      if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method))
        return deny(404);
      const h = request.headers;
      const cookies = h.get('cookie');
      if (!accessCookiesOnly(cookies) ||
          h.has('authorization') || h.has('range') || h.has('next-action')) return deny(503);
      if (env.GENERATION !== generation || expired()) return deny(503);

      if (!url.pathname.startsWith('/_next/')) {
        const headers = new Headers();
        for (const name of ['rsc', 'next-router-segment-prefetch', 'x-verdict-history', 'x-verdict-pilot-generation']) {
          if (h.has(name)) headers.set(name, h.get(name));
        }
        // The internal handler accepts only its fixed, non-routable origin.
        const res = await catalogue.fetch(new Request('https://pilot.invalid' + url.pathname, {
          method: request.method, headers,
        }), env);
        return expired() ? deny(503) : res;
      }
      const path = url.pathname;
      if (!/^\/_next\/static\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:js|css|woff2|ico|png)$/.test(path) ||
          !Object.hasOwn(assets, path)) return deny(404);
      const { length, sha } = assets[path];
      if (!Number.isSafeInteger(length) || length < 1 || length > 2097152) return deny(503);
      try {
        const res = await env.ASSETS.fetch(url.origin + path, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
        if (res.status !== 200 || res.headers.has('set-cookie') || !res.body) return deny(503);
        const bytes = new Uint8Array(length);
        let offset = 0;
        for await (const chunk of res.body) {
          if (offset + chunk.length > length) return deny(503);
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        if (offset !== length || createHash('sha256').update(bytes).digest('hex') !== sha || expired()) return deny(503);
        return new Response(request.method === 'HEAD' ? null : bytes, {
          headers: { ...privateHeaders, 'Content-Type': types[path.split('.').at(-1)] },
        });
      } catch {
        return deny(503);
      }
    },
  };
}
