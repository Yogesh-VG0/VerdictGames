import { cataloguePickerSlug } from '../../src/lib/catalogue-picker.mjs';

// Only for same-zone catalogue routes. Never serve the storage namespace.
// Internal sentinel only. No HTTP response can authorize a retry.
export const admittedMissingPack = Symbol('admitted missing pack');
const site = 'https://www.verdict.games';
const securityKeys = [
  'Content-Security-Policy',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Strict-Transport-Security',
  'Referrer-Policy',
  'Permissions-Policy',
];
const privateHeaders = [
  'cookie',
  'authorization',
  'range',
  'next-action',
  'x-http-method-override',
  'x-middleware-subrequest',
  'x-prerender-revalidate',
  'x-vg-origin',
];
const navigationHeaders = [
  'next-router-state-tree',
  'next-router-prefetch',
  'next-router-segment-prefetch',
  'next-url',
];

function closed(status = 503) {
  return new Response(null, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'CDN-Cache-Control': 'no-store',
      'Vercel-CDN-Cache-Control': 'no-store',
    },
  });
}

// Only a nonce-bound positive visibility check can ask the browser to
// discard the covered document. Never convert this response into a 204.
function freshLoad(response, requestHeaders) {
  const h = response.headers;
  if (response.status !== 204 || h.has('location') || h.has('set-cookie') ||
      h.get('cache-control') !== 'private, no-store' ||
      h.get('x-verdict-history') !== requestHeaders.get('x-verdict-history') ||
      !/^[1-9]\d*\.[a-f0-9]{64}$/.test(h.get('x-verdict-revision') ?? '')) return closed();
  const reply = closed(409);
  reply.headers.set('x-verdict-history', h.get('x-verdict-history'));
  reply.headers.set('x-verdict-revision', h.get('x-verdict-revision'));
  reply.headers.set('x-verdict-reload', requestHeaders.get('x-verdict-pilot-generation'));
  return reply;
}

// Cloudflare may rewrite Accept-Encoding before dispatch. Only the original
// client value can authorize sending a compressed representation.
export function acceptsPackedBytes(value) {
  if (typeof value !== 'string' || value.length > 512) return false;
  const gzip = value
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^gzip\b/i.test(v));
  return (
    gzip.length === 1 &&
    /^gzip(?:\s*;\s*q=(?:1(?:\.0{0,3})?|0\.[0-9]{1,3}))?$/i.test(gzip[0]) &&
    !/q=0\.0+$/i.test(gzip[0])
  );
}

export function catalogueRouter({
  origin,
  routes,
  hasPicker = () => false,
  generation,
  expires,
  pilot,
  dynamic: originFetch,
  security,
  deployment,
}) {
  if (
    origin !== site ||
    !routes ||
    !Number.isSafeInteger(expires) ||
    !/^[a-f0-9]{64}$/.test(generation) ||
    !/^vgcat-[a-f0-9]{32}$/.test(deployment) ||
    typeof originFetch !== 'function' ||
    typeof pilot?.fetch !== 'function' ||
    !securityKeys.every((key) => security?.[key]) ||
    /localhost|127\.0\.0\.1/.test(security['Content-Security-Policy'])
  ) {
    throw Error('Invalid catalogue deployment');
  }
  return async function dispatch(req, env, ctx) {
    // No private RPC may leave the Worker for the public origin, including
    // a check racing an expired generation or an incompatible client.
    const dynamic = env.PRIVATE_READBACK ? () => closed() : originFetch;
    const url = new URL(req.url),
      h = req.headers;
    if (url.origin !== site || /^\/[a-f0-9]{64}\.bin$/i.test(url.pathname)) return closed(404);
    // Only a canonical single selection may share the game's admission.
    const selection = cataloguePickerSlug(url.pathname, url.search);
    const path = selection ? '/game/' + selection : url.pathname;
    // A CDN rule may outlive a slug. The private adapter can ask for a
    // visibility check on an absent document, never a pack or Flight body.
    const gap = env.PRIVATE_READBACK===true && env.allowInventoryGap===true &&
      typeof env.onMissingDocument==='function' && req.method==='GET' && (!url.search || Boolean(selection)) &&
      !h.has('rsc') && !h.has('x-verdict-history') && !h.has('x-verdict-pilot-generation');
    const selected =
      env.PUBLIC_GENERATION === generation &&
      env.ACTIVE_GENERATION === generation &&
      env.FLIGHT_GENERATION === generation &&
      (gap || (Object.hasOwn(routes, path) && (!selection || hasPicker(path))));
    const enabled = selected && Date.now() < expires;
    const history = h.has('x-verdict-pilot-generation');
    const flight = h.has('rsc');
    const client = h.get('x-deployment-id');
    const pinned = client?.startsWith('vgcat-');
    const privateRequest = privateHeaders.some((key) => h.has(key));
    if (history) {
      if (
        !selected ||
        privateHeaders.some(key => key !== 'cookie' && h.has(key)) ||
        (h.has('sec-fetch-site') && h.get('sec-fetch-site') !== 'same-origin') ||
        req.method !== 'HEAD' ||
        (url.search && !selection) ||
        flight ||
        client !== null ||
        navigationHeaders.some(key => h.has(key)) ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(h.get('x-verdict-history') ?? '') ||
        !/^[0-9a-f]{64}$/.test(h.get('x-verdict-pilot-generation') ?? '')
      )
        return closed();
      // No pack was selected and no denial occurred. The dynamic origin can
      // authorize a fresh load only, never restoration of an expired page.
      if (!enabled) {
        try {
          const check = new Request(site + path, {
            method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2000),
            headers: { 'x-verdict-history': h.get('x-verdict-history'), 'cache-control': 'no-store' },
          });
          const reply = await dynamic(check);
          if (reply.headers.has('x-verdict-pilot-generation')) return closed();
          return freshLoad(reply, h);
        } catch {
          return closed();
        }
      }
    } else {
      // Ordinary Next history checks must reach its own revision guard.
      if (h.has('x-verdict-history')) return pinned ? closed() : dynamic(req);
      const compatible =
        enabled &&
        !privateRequest &&
        req.method === 'GET' &&
        acceptsPackedBytes(req.cf?.clientAcceptEncoding);
      if (flight) {
        if (!pinned) return dynamic(req);
        if (selection) return closed(409);
        // Never mix an old asset graph with a new Flight tree.
        if (
          !compatible ||
          client !== deployment ||
          h.get('rsc') !== '1' ||
          (url.search && !/^\?_rsc=[A-Za-z0-9_-]{1,96}$/.test(url.search))
        )
          return closed(409);
      } else if (
        !compatible ||
        (url.search && !selection) ||
        client !== null ||
        navigationHeaders.some((k) => h.has(k))
      ) {
        return dynamic(req);
      }
    }

    const headers = new Headers({ 'accept-encoding': history ? 'identity' : 'gzip' });
    for (const key of [
      'rsc',
      'next-router-segment-prefetch',
      'x-verdict-history',
      'x-verdict-pilot-generation',
    ]) {
      if (h.has(key)) headers.set(key, h.get(key));
    }
    if (history) headers.set('x-verdict-pilot-generation', generation);
    // Never retry a denial or an unverified response.
    try {
      const res = await pilot.fetch(
        new Request('https://pilot.invalid' + path + (selection ? '?picker' : ''), {
          method: req.method,
          headers,
        }),
        env,
        ctx,
      );
      if (res === admittedMissingPack) {
        if (history || flight || (selection && !gap) || Date.now() >= expires) return closed();
        if (env.PRIVATE_READBACK)
          return typeof env.onMissingDocument === 'function' ? env.onMissingDocument() : closed();
        // A single same-zone document request. The origin checks visibility
        // again and keeps its own authentication, rate and withdrawal rules.
        const fallback = await dynamic(new Request(req, {
          redirect: 'manual', signal: AbortSignal.timeout(4000),
        }));
        return fallback.status >= 500 ? closed() : fallback;
      }
      const out = new Headers(res.headers);
      if (
        out.has('location') ||
        out.has('set-cookie') ||
        out.get('cache-control') !== 'private, no-store' ||
        Date.now() >= expires
      )
        return closed();
      if (history) {
        if (
          res.status !== 204 ||
          out.get('x-verdict-history') !== h.get('x-verdict-history') ||
          out.get('x-verdict-pilot-generation') !== generation ||
          !/^[1-9]\d*\.[a-f0-9]{64}$/.test(out.get('x-verdict-revision') ?? '')
        )
          return closed();
        // A cookie may signal a new session. It never enters the pilot.
        if (h.has('cookie') || h.get('x-verdict-pilot-generation') !== generation)
          return freshLoad(res, h);
        return res;
      }
      if (
        res.status !== 200 ||
        !res.body ||
        out.get('content-encoding') !== 'gzip' ||
        out.get('x-robots-tag') !== 'noindex' ||
        out.get('content-type')?.split(';')[0] !== (flight ? 'text/x-component' : 'text/html')
      )
        return closed();
      if (!flight) {
        if (out.get('server-timing') !== 'verdict-pilot;desc="' + generation + '"') return closed();
        out.delete('x-robots-tag');
      }
      out.set('x-nextjs-deployment-id', deployment);
      for (const key of securityKeys) out.set(key, security[key]);
      return new Response(res.body, { status: 200, headers: out, encodeBody: 'manual' });
    } catch {
      return closed();
    }
  };
}
