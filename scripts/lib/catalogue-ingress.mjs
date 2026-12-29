import { randomBytes, timingSafeEqual } from 'node:crypto';
import { acceptsPackedBytes } from './catalogue-router.mjs';

export const catalogueSite = 'https://www.verdict.games';
// This hostname is an origin identity only. No DNS or public HTTP endpoint
// is enabled by the private service check.
export const catalogueIngress = 'https://catalogue-origin.verdict.games';
export const privateFields = [
  'cookie','authorization','proxy-authorization','range','next-action','x-http-method-override',
  'x-middleware-subrequest','x-prerender-revalidate','x-vercel-protection-bypass',
  'x-verdict-service-generation','x-verdict-service-format',
];
export const flightFields = ['next-router-state-tree','next-router-segment-prefetch','next-router-prefetch','next-url'];
const closed = (status = 503) => new Response(null,{status,headers:{
  'cache-control':'private, no-store','cdn-cache-control':'no-store','vercel-cdn-cache-control':'no-store',
}});
const hex = /^[0-9a-f]{64}$/;
const bytes = new TextEncoder();

// Only the CDN injects the origin credential. Neither the probe marker nor
// the deployment ID grants visibility. Never relay a credential to a pack.
export function ingressRequest(req, key, release, now = Date.now()) {
  const h = req.headers;
  const originKey = h.get('x-vg-origin');
  const url = new URL(req.url);
  if (typeof key !== 'string' || !hex.test(key) || !hex.test(originKey ?? '') ||
      !timingSafeEqual(bytes.encode(key),bytes.encode(originKey)) ||
      url.origin !== catalogueIngress || url.username || url.password || url.hash ||
      privateFields.some(name => h.has(name)) || req.method !== 'GET' || req.body ||
      !release || !hex.test(release.generation) || !/^vgcat-[0-9a-f]{32}$/.test(release.deployment) ||
      h.get('x-vg-catalogue-trial') !== release.deployment ||
      !Number.isSafeInteger(release.capturedAt) || release.capturedAt > now ||
      release.expires !== release.capturedAt + 21600000 || release.expires <= now ||
      !acceptsPackedBytes(req.cf?.clientAcceptEncoding) ||
      h.has('x-verdict-history') || h.has('x-verdict-pilot-generation')) return null;
  const headers = new Headers({'x-verdict-service-generation':release.generation,
    'x-verdict-service-format':'gzip','accept-encoding':'gzip'});
  const asset = /^\/vg-catalogue\/_next\/static\/(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\.(?:js|css|png|ico|woff2)$/.test(url.pathname);
  if (!asset && !/^\/(?:game\/[a-z0-9_-]{1,100}|developers\/[a-z0-9_-]{1,150})$/.test(url.pathname)) return null;
  if (h.has('rsc')) {
    if (asset || h.get('rsc') !== '1' || h.get('x-deployment-id') !== release.deployment ||
        (url.search && !/^\?_rsc=[A-Za-z0-9_-]{1,96}$/.test(url.search))) return null;
    headers.set('rsc','1');
    headers.set('x-deployment-id',release.deployment);
    const part = h.get('next-router-segment-prefetch');
    if (part !== null) headers.set('next-router-segment-prefetch',part);
  } else if (h.has('x-deployment-id') || flightFields.some(name=>h.has(name)) ||
      (url.search && !(asset && url.search === '?dpl=' + release.deployment))) return null;
  return new Request(catalogueSite+url.pathname,{headers,redirect:'manual',signal:AbortSignal.timeout(4000)});
}

export function catalogueOrigin(service, key, release) {
  return async req => {
    try {
      const input = ingressRequest(req,key,release);
      if (!input) return closed(404);
      const res = await service.fetch(input);
      const h = res.headers;
      const asset = new URL(input.url).pathname.startsWith('/vg-catalogue/');
      const flight = input.headers.has('rsc');
      if (res.status !== 200 || !res.body || h.has('location') || h.has('set-cookie') ||
          h.has('x-vg-origin') || h.has('x-vercel-id') || Date.now() >= release.expires ||
          (asset ? h.get('cache-control') !== 'public, max-age=31536000, immutable' :
            h.get('cache-control') !== 'private, no-store' ||
            h.get('x-nextjs-deployment-id') !== release.deployment ||
            h.get('content-encoding') !== 'gzip' ||
            h.get('content-type')?.split(';')[0] !== (flight ? 'text/x-component' : 'text/html') ||
            (!flight && (h.has('x-robots-tag') || !h.get('content-security-policy') ||
              h.get('server-timing') !== 'verdict-pilot;desc="' + release.generation + '"')))) {
        await res.body?.cancel();
        return closed();
      }
      return res;
    } catch {
      return closed();
    }
  };
}

// Binding only. Neither handler grants a public Worker endpoint.
export function pinnedService(worker, env, ctx, release) {
  return {fetch(req) {
    if (req.headers.get('x-verdict-service-generation') !== release.generation ||
        Date.now() >= release.expires) return closed();
    if (req.headers.get('x-verdict-service-format') === 'gzip')
      req = new Request(req,{cf:{clientAcceptEncoding:'gzip'}});
    return worker.fetch(req,{...env,PRIVATE_READBACK:true},ctx);
  }};
}

// Exercise the full origin adapter inside the existing private receipt RPC.
// Use an ephemeral test credential, never a deployed origin secret.
export function privateIngress(worker, env, ctx, release) {
  const key = randomBytes(32).toString('hex');
  const read = catalogueOrigin(pinnedService(worker,env,ctx,release),key,release);
  return {fetch(req) {
    return read(new Request(catalogueIngress + new URL(req.url).pathname,{
      cf:{clientAcceptEncoding:'gzip'},
      headers:{'x-vg-origin':key,'x-vg-catalogue-trial':release.deployment},
    }));
  }};
}
