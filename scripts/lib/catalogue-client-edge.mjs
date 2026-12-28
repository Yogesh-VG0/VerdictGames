import { boundedBytes } from './catalogue-bytes.mjs';
import { createHash } from 'node:crypto';

// Only index entries from verified browser manifests are client-readable.
// Do not pass cookies, Range, preconditions, redirects or user URLs into
// the shared binding. Pack keys never match the browser index.
const prefix = '/vg-catalogue/_next/static/';
const failure = status => new Response(null, {
  status, headers: { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' },
});
const types = {
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  woff2: 'font/woff2', png: 'image/png', ico: 'image/x-icon',
};

export function withBrowserAssets(catalogue, files) {
  return {
    async fetch(request, env, ctx) {
      const { origin, pathname } = new URL(request.url);
      if (origin !== 'https://www.verdict.games') return failure(404);
      if (!pathname.startsWith('/vg-catalogue/')) return catalogue.fetch(request, env, ctx);
      const path = pathname.slice(prefix.length);
      if (!pathname.startsWith(prefix) || !Object.hasOwn(files, path) ||
          !['GET', 'HEAD'].includes(request.method)) return failure(404);
      const ext = path.split('.').at(-1);
      const [digest, size] = files[path];
      if (!Object.hasOwn(types, ext) || !Number.isSafeInteger(size) || size < 1 || size > 2097152) return failure(503);
      try {
        const asset = await env.ASSETS.fetch('https://pilot.invalid' + prefix + path, {
          redirect: 'manual', headers: { 'accept-encoding': 'identity' }, signal: AbortSignal.timeout(2000),
        });
        if (asset.status !== 200 || !asset.body || asset.headers.has('content-encoding') ||
            asset.headers.has('set-cookie') || asset.headers.has('location') ||
            (asset.headers.has('content-length') && Number(asset.headers.get('content-length')) !== size)) return failure(503);
        const data = await boundedBytes(asset.body, size);
        if (data.byteLength !== size || createHash('sha256').update(data).digest('hex') !== digest)
          return failure(503);
        return new Response(request.method === 'HEAD' ? null : data, { headers: {
          'Content-Type': types[ext], 'Content-Length': String(size),
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex',
        } });
      } catch {
        return failure(503);
      }
    },
  };
}
