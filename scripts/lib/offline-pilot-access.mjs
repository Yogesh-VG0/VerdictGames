import { createHash } from 'node:crypto';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { offlineCataloguePilot } from './offline-catalogue-pilot.mjs';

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
export function offlinePilotAccess({ index, capturedAt, audience, files }) {
  if (!/^[a-f0-9]{64}$/.test(audience) || typeof audience !== 'string')
    throw Error('Missing pilot Access audience');
  const generation = createHash('sha256').update(JSON.stringify([catalogueRevision, capturedAt, index])).digest('hex');
  const catalogue = offlineCataloguePilot(index, capturedAt);
  const assets = structuredClone(files);
  const expired = () => Date.now() < capturedAt || Date.now() >= capturedAt + 21600000;
  return {
    async fetch(request, env, ctx) {
      if (ctx?.access?.aud !== audience) return deny(403);
      const url = new URL(request.url);
      if (url.origin !== 'https://pilot.invalid' || !['GET', 'HEAD'].includes(request.method))
        return deny(404);
      const h = request.headers;
      const cookies = h.get('cookie');
      if ((cookies !== null && !/^CF_Authorization=[a-zA-Z0-9_.-]+$/.test(cookies)) ||
          h.has('authorization') || h.has('range') || h.has('next-action')) return deny(503);
      if (env.GENERATION !== generation || expired()) return deny(503);

      if (!url.pathname.startsWith('/_next/')) {
        const headers = new Headers();
        for (const name of ['rsc', 'next-router-segment-prefetch', 'x-verdict-history', 'x-verdict-pilot-generation']) {
          if (h.has(name)) headers.set(name, h.get(name));
        }
        return catalogue.fetch(new Request(url, { method: request.method, headers }), env);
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
