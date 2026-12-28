import { timingSafeEqual } from 'node:crypto';

// Only a pre-authorized server may ask for a representation. No browser
// request, request URL or forwarded credential reaches the catalogue router.
const endpoint =
  'https://verdictgames-catalogue-release.yogeshvadivel456.workers.dev/internal/catalogue';
const refuse = (stage, status = 404) =>
  new Response(null, {
    status,
    headers: {
      'cache-control': 'private, no-store',
      'cdn-cache-control': 'no-store',
      'vercel-cdn-cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'x-vg-stage': stage,
    },
  });
function authenticated(req, key) {
  const supplied = req.headers.get('x-vg-origin');
  if (!/^[a-f0-9]{64}$/.test(key ?? '') || !/^[a-f0-9]{64}$/.test(supplied ?? '')) return false;
  const encode = new TextEncoder();
  return timingSafeEqual(encode.encode(supplied), encode.encode(key));
}

export function createCatalogueOrigin({ index, generation, deployment, expires, dispatch }) {
  return {
    async fetch(req, env, ctx) {
      if (
        req.url !== endpoint ||
        req.method !== 'POST' ||
        !authenticated(req, env.CATALOGUE_ORIGIN_KEY)
      )
        return refuse('origin');
      if (
        req.headers.get('content-type') !== 'application/json' ||
        [
          'authorization',
          'cookie',
          'next-action',
          'range',
          'x-http-method-override',
          'x-prerender-revalidate',
        ].some((k) => req.headers.has(k))
      )
        return refuse('input');
      if (env.APPROVED_GENERATION !== generation || Date.now() >= expires)
        return refuse('disabled', 503);
      let args;
      try {
        const text = await req.text();
        if (text.length > 1024) return refuse('input');
        args = JSON.parse(text);
      } catch {
        return refuse('input');
      }
      if (!Array.isArray(args) || args.length !== 7) return refuse('input');
      const [path, version, release, kind, segment, nonce, encoding] = args;
      if (typeof path !== 'string' || !Object.hasOwn(index, path)) return refuse('route');
      if (version !== deployment || release !== generation) return refuse('version', 503);
      if (!['identity', 'gzip'].includes(encoding) || !['doc', 'flight', 'history'].includes(kind))
        return refuse('input');
      const headers = new Headers();
      if (kind === 'flight') {
        headers.set('rsc', '1');
        headers.set('x-deployment-id', deployment);
        if (segment !== null) {
          const prefix = '/' + path.split('/')[1];
          if (
            ![
              '/_head',
              '/_index',
              '/_tree',
              prefix,
              prefix + '/$d$slug',
              prefix + '/$d$slug/__PAGE__',
            ].includes(segment)
          )
            return refuse('input');
          headers.set('next-router-segment-prefetch', segment);
        }
      } else if (segment !== null) return refuse('input');
      if (kind === 'history') {
        if (typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(nonce)) return refuse('input');
        headers.set('x-verdict-history', nonce);
        headers.set('x-verdict-pilot-generation', generation);
      } else if (nonce !== null) return refuse('input');
      const clean = new Request('https://www.verdict.games' + path, {
        method: kind === 'history' ? 'HEAD' : 'GET',
        headers,
        cf: { clientAcceptEncoding: encoding },
      });
      const result = await dispatch(clean, env, ctx);
      result.headers.set('vercel-cdn-cache-control', 'no-store');
      return result;
    },
  };
}
