import { randomBytes, timingSafeEqual } from 'node:crypto';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { acceptsPackedBytes } from './catalogue-router.mjs';
import { cataloguePickerSlug } from '../../src/lib/catalogue-picker.mjs';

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
function ingressRequest(req, key, release, ordinary, now = Date.now()) {
  const h = req.headers;
  const originKey = h.get('x-vg-origin');
  const url = new URL(req.url);
  if (typeof key !== 'string' || !hex.test(key) || !hex.test(originKey ?? '') ||
      !timingSafeEqual(bytes.encode(key),bytes.encode(originKey)) ||
      url.origin !== catalogueIngress || url.username || url.password || url.hash ||
      privateFields.some(name => h.has(name)) || req.method !== 'GET' || req.body ||
      !release || !hex.test(release.generation) || !/^vgcat-[0-9a-f]{32}$/.test(release.deployment) ||
      !Number.isSafeInteger(release.capturedAt) || release.capturedAt > now ||
      release.expires !== release.capturedAt + 21600000 ||
      !acceptsPackedBytes(req.cf?.clientAcceptEncoding) ||
      h.has('x-verdict-history') || h.has('x-verdict-pilot-generation')) return null;
  const headers = new Headers({'x-verdict-service-generation':release.generation,
    'x-verdict-service-format':'gzip','accept-encoding':'gzip'});
  const asset = /^\/vg-catalogue\/_next\/static\/(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\.(?:js|css|png|ico|woff2)$/.test(url.pathname);
  if (ordinary && (h.has('x-vg-catalogue-trial') || url.searchParams.has(dynamicMarker) ||
      url.searchParams.has('rawgId'))) return null;
  const trial = ordinary ? release.deployment : h.get('x-vg-catalogue-trial');
  if (trial !== release.deployment && (!asset || !/^vgcat-[0-9a-f]{32}$/.test(trial ?? ''))) return null;
  const compare = ordinary && url.pathname==='/compare' && !h.has('rsc') && url.searchParams.has('g1');
  if (!asset && !compare && !/^\/(?:game\/[a-z0-9_-]{1,100}|developers\/[a-z0-9_-]{1,150})$/.test(url.pathname)) return null;
  if (h.has('rsc')) {
    if (asset || h.get('rsc') !== '1' || h.get('x-deployment-id') !== release.deployment ||
        (url.search && !/^\?_rsc=[A-Za-z0-9_-]{1,96}$/.test(url.search))) return null;
    headers.set('rsc','1');
    headers.set('x-deployment-id',release.deployment);
    const part = h.get('next-router-segment-prefetch');
    if (part !== null) headers.set('next-router-segment-prefetch',part);
  } else if (h.has('x-deployment-id') || flightFields.some(name=>h.has(name)) ||
      (url.search && !asset && !ordinary)) return null;
  // A single literal g1 has a separate HTML part inside its game's pack.
  if (compare && cataloguePickerSlug(url.pathname,url.search))
    return new Request(catalogueSite+url.pathname+url.search,{headers,redirect:'manual',signal:AbortSignal.timeout(4000)});
  // Never serve a query variant from a canonical pack. Preserve the
  // original query for the dynamic application and exclude the second hop.
  if (ordinary && !asset && !h.has('rsc') && url.search)
    return new Request(catalogueSite+url.pathname+url.search);
  if (asset) {
    const id = url.search ? /^\?dpl=(vgcat-[a-f0-9]{32})$/.exec(url.search)?.[1] : null;
    if (!release.assets || (url.search && !id)) return null;
    const listed = map => map && Object.hasOwn(map,url.pathname) && map[url.pathname] === true;
    // While the CDN still pins the previous trial, allow its exact files
    // only. A shared font may lack dpl, but it must belong to that graph.
    if (trial !== release.deployment && ((id && id !== trial) || !Object.hasOwn(release.assets,trial) ||
        !listed(release.assets[trial]))) return null;
    if (id ? !listed(release.assets[id]) : !Object.values(release.assets).some(listed)) return null;
  }
  return new Request(catalogueSite+url.pathname,{headers,redirect:'manual',signal:AbortSignal.timeout(4000)});
}

// Only this in-process callback can signal an admitted missing pack.
// No HTTP status, response header, exception or external request can do so.
const admittedGap = Symbol('verified document gap');
export const dynamicMarker = '__vg_dynamic';
function returnToSite(input) {
  const url = new URL(input.url);
  const picker = cataloguePickerSlug(url.pathname,url.search);
  if (input.headers.has('rsc') || url.pathname.startsWith('/vg-catalogue/') ||
      withdrawnCatalogueFallback(picker ? '/game/'+picker : url.pathname)) return closed();
  // The CDN excludes this query before any rewrite. The original application
  // still performs all of its own visibility, withdrawal and session checks.
  url.searchParams.set(dynamicMarker,'1');
  return new Response(null,{status:307,headers:{
    location:url.href,'cache-control':'private, no-store','cdn-cache-control':'no-store',
    'vercel-cdn-cache-control':'no-store','referrer-policy':'no-referrer',
  }});
}

export function catalogueOrigin(service, key, release, ordinary = false) {
  return async req => {
    try {
      const input = ingressRequest(req,key,release,ordinary);
      if (!input) return closed(404);
      // Stop selecting new HTML near expiry. Give its remaining browser
      // assets and Flight requests time to finish within the original lease.
      const doc = !input.headers.has('rsc') && !new URL(input.url).pathname.startsWith('/vg-catalogue/');
      const url = new URL(input.url);
      if (doc && url.search && !cataloguePickerSlug(url.pathname,url.search)) return returnToSite(input);
      if (Date.now() >= release.expires || (doc && Date.now()+30000 >= release.expires))
        return returnToSite(input);
      const res = await service.fetch(input);
      if (res === admittedGap) return returnToSite(input);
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
export function pinnedService(worker, env, ctx, release, onMissingDocument) {
  return {fetch(req) {
    if (req.headers.get('x-verdict-service-generation') !== release.generation ||
        Date.now() >= release.expires) return closed();
    if (req.headers.get('x-verdict-service-format') === 'gzip')
      req = new Request(req,{cf:{clientAcceptEncoding:'gzip'}});
    return worker.fetch(req,{...env,PRIVATE_READBACK:true,onMissingDocument},ctx);
  }};
}

// Assemble inside the service Worker. An external service binding can
// never manufacture the process-local missing-document signal.
export function catalogueHandler(worker,env,ctx,key,release,ordinary = false) {
  return catalogueOrigin(pinnedService(worker,env,ctx,release,()=>admittedGap),key,release,ordinary);
}

// The origin canary is limited to the two documents verified by the
// hosted receipt, their matching Flight trees and manifest-indexed assets.
// A retained binding from an earlier version must never arm a new generation.
export function trialIngress(req, worker, env, ctx, release) {
  const { CATALOGUE_TRIAL_ACCESS: grant, ...bindings } = env;
  // Existing grants can never admit an unmarked browser. A future
  // promotion must explicitly bind the verified retained generation.
  const prefix = typeof grant==='string' && /^(retained-v1:|catalogue-v1:)/.exec(grant)?.[1];
  const ordinary = Boolean(prefix);
  const access = ordinary ? grant.slice(prefix.length) : grant;
  if (typeof access !== 'string' || !/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(access) ||
      access.slice(0,64) !== release.generation || env.ACTIVE_GENERATION !== release.generation ||
      env.FLIGHT_GENERATION !== release.generation || env.PUBLIC_GENERATION !== release.generation ||
      env.CLIENT_SHA256 !== release.client || !env.LEDGER || !env.VERDICT_VISIBILITY_ACCESS)
    return closed(404);
  const path = new URL(req.url).pathname;
  const inventory = prefix==='catalogue-v1:';
  if (!inventory && path !== '/game/portal-2' && path !== '/developers/wooden-crow' &&
      !path.startsWith('/vg-catalogue/_next/static/')) return closed(404);
  return catalogueHandler(worker, {...bindings,allowInventoryGap:inventory}, ctx, access.slice(65), release, ordinary)(req);
}

// Exercise the full origin adapter inside the existing private receipt RPC.
// Use an ephemeral test credential, never a deployed origin secret.
export function privateIngress(worker, env, ctx, release) {
  const key = randomBytes(32).toString('hex');
  const read = catalogueHandler(worker,env,ctx,key,release);
  return {fetch(req) {
    return read(new Request(catalogueIngress + new URL(req.url).pathname,{
      cf:{clientAcceptEncoding:'gzip'},
      headers:{'x-vg-origin':key,'x-vg-catalogue-trial':release.deployment},
    }));
  }};
}
