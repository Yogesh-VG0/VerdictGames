import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';
import { admittedCatalogue, readWindow, reserveCatalogueRead } from './read-admission.mjs';

export const applicationPaths = Object.freeze(['/about','/privacy','/terms','/news','/deals','/free-to-play','/compare','/reviews']);
// Only bare, anonymous forms. Never render a callback, query string or session.
export const anonymousForms = Object.freeze(['/auth/confirm','/reset-password','/settings']);
export const viewPaths = Object.freeze(['/search?__vg_prepare=search','/explore?__vg_prepare=genre','/library/lists/__vg_prepare']);
const offlinePaths = [...applicationPaths,...anonymousForms,...viewPaths];
function viewFor(url) {
  const q=url.searchParams;
  if (url.search.length>2048 || [...q.keys()].some(k=>k.startsWith('_') || q.getAll(k).length!==1)) return;
  if (url.pathname==='/search' && !q.has('tab') && /[\p{L}\p{N}]/u.test(q.get('q')??'')) return viewPaths[0];
  if (url.pathname==='/explore' && q.get('type')==='genre') return viewPaths[1];
  if (!url.search && /^\/library\/lists\/[a-zA-Z0-9_-]{1,150}$/.test(url.pathname)) return viewPaths[2];
}
export const cataloguePaths = Object.freeze(['/','/explore?type=all-time&sort=rating','/calendar','/search','/explore']);
// Only explicit build-time public discovery requests. Never learn keys from visitor traffic.
// A different spelling, parameter order, page or filter always goes to the normal handler.
export function discoveryDocument(path) {
  if (typeof path!=='string' || path.length>320) return false;
  if (path==='/api/search') return true;
  if (/^\/api\/search\?q=[A-Za-z0-9+_-]{3,100}$/.test(path)) return true;
  return /^\/api\/rawg\/lists\?type=genre(?:&page=1)?(?:&pageSize=(?:[1-9]|[12][0-9]|3[0-9]|40))?&genre=[a-z-]{1,40}(?:&sort=(?:default|rating|newest|oldest|name-asc|name-desc))?$/.test(path);
}
const privatePath = /^\/(?:api\/(?:auth|library|admin|follow|profile|recommendations|lists|internal|cron|ingest)|admin|auth|library|settings|profile|reset-password|lists)(?:\/|$)/;
async function forward(request, env, url) {
  try {
    const response = await env.APP.fetch(request);
    if (!privatePath.test(url.pathname) && !request.headers.has('cookie') &&
        !request.headers.has('authorization') && !request.headers.has('proxy-authorization') && !response.headers.has('set-cookie') &&
        ['GET','HEAD'].includes(request.method)) return response;
    const out = new Response(response.body, response);
    for (const name of ['Cache-Control','CDN-Cache-Control','Cloudflare-CDN-Cache-Control','Vercel-CDN-Cache-Control'])
      out.headers.set(name,'private, no-store');
    return out;
  } catch { return blocked(503); }
}

const digest = /^[a-f0-9]{64}$/;
const origin = 'https://www.verdict.games';
const blocked = status => new Response(null,{status,headers:{
  'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store','X-Robots-Tag':'noindex'
}});
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
export const hashShell = async bytes => hex(await crypto.subtle.digest('SHA-256',bytes));
const privateHeaders = ['authorization','proxy-authorization','cookie','rsc','next-router-prefetch','next-router-state-tree',
  'next-router-segment-prefetch','next-url','next-action','x-middleware-prefetch','x-verdict-publication-projection',
  'range','if-none-match','if-modified-since','x-http-method-override','origin'];

// Embed only the independently prepared application documents. No URL
// exposes the byte store. Catalogue data still needs a visibility grant.
export function embeddedApplication(manifest, documents) {
  if (manifest?.kind!=='application') throw Error('Expected offline application pages');
  const shell=publicShell(manifest);
  const files=new Map();
  for (const {hash,size} of manifest.pages) {
    const html=documents[hash];
    if (typeof html!=='string' || html.length>size) throw Error('Missing application bytes');
    files.set(hash,html);
  }
  const encoder=new TextEncoder();
  const store={fetch(request){
    const html=files.get(new URL(request.url).pathname.slice(1));
    if (html===undefined) return blocked(404);
    const bytes=encoder.encode(html);
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  }};
  // Pinned service bindings may be inherited. A spread loses the release
  // pin and makes every otherwise valid shell fail verification.
  return {fetch(request,env){
    return shell.fetch(request,Object.create(env,{SHELL_BYTES:{value:store}}));
  }};
}

// Only called with a release bound at build time. Pin the hash of the entire
// shell manifest separately from the active signed catalogue generation.
// SHELL_BYTES must be private (never a public static asset directory).
export function publicShell(release, application) {
  if (application && (application.kind!=='application' || release.kind==='application'))
    throw Error('Invalid application release');
  const staticApp=application && publicShell(application);
  const encoded = JSON.stringify(release);
  const { generation, issued, expires, pages } = JSON.parse(encoded);
  const independent = release.kind==='application';
  const paths = independent ? offlinePaths : cataloguePaths;
  // Previous immutable builds omitted the signed-out settings page. Continue
  // accepting those exact sets until their existing leases expire.
  const applicationCount=pages?.length-(Array.isArray(pages)&&pages.some(p=>p.path==='/settings')?1:0);
  const formsCount=applicationPaths.length+anonymousForms.length-1;
  if ((release.kind!==undefined && !independent) || !digest.test(generation) || !Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
      expires<=issued || expires-issued>(independent ? 86400000 : 300000) || !Array.isArray(pages) || !pages.length ||
      (independent && (!applicationPaths.every(path=>pages.some(page=>page.path===path)) ||
        ![applicationPaths.length,formsCount,formsCount+viewPaths.length].includes(applicationCount) ||
        (applicationCount===applicationPaths.length&&pages.length!==applicationCount) ||
        (applicationCount===formsCount && pages.some(p=>viewPaths.includes(p.path))))) ||
      pages.length>paths.length+32 ||
      pages.some(p=>(!paths.includes(p.path) && (independent || !discoveryDocument(p.path)))||!digest.test(p.hash)||!Number.isInteger(p.size)||p.size<1||p.size>1048576) ||
      new Set(pages.map(p=>p.path)).size!==pages.length) throw Error('Invalid public release');
  let pin;
  return {async fetch(request,env) {
    const url=new URL(request.url);
    if (url.origin!==origin || url.pathname.startsWith('/__shell/')) return blocked(404);
    if (url.searchParams.has('__vg_prepare')) return blocked(404);
    const view=viewFor(url);
    if (staticApp && (view || offlinePaths.includes(url.pathname))) return staticApp.fetch(request,env);
    const page=pages.find(p=>view ? p.path===view : origin+p.path===url.href);
    const json=page && discoveryDocument(page.path);
    const owned=view===viewPaths[2];
    if (!page || (json && request.method!=='GET') || !['GET','HEAD'].includes(request.method) || privateHeaders.some(k=>request.headers.has(k) && !(view && k==='cookie')) ||
        !request.headers.get('accept')?.split(',').some(v=>json ? ['application/json','*/*'].includes(v.trim()) : v.trim()==='text/html')) return forward(request,env,url);
    const fresh=()=>issued<=Date.now() && Date.now()<expires &&
      (independent ? env.APP_BUILD===generation :
        env.PUBLIC_CATALOGUE_GENERATION===generation && env.READ_ADMISSION_GENERATION===generation);
    try {
      if (!fresh() || (independent?env.APP_SHELL_MANIFEST:env.PUBLIC_SHELL_MANIFEST)!==await (pin??=hashShell(new TextEncoder().encode(encoded)))) return blocked(503);
      if (owned) {
        const auth=await env.APP.fetch(new Request(origin+'/api/lists/'+url.pathname.split('/').pop()+'?scope=mine',{
          method:'HEAD',headers:{cookie:request.headers.get('cookie')??''},redirect:'manual',signal:AbortSignal.timeout(4000)
        }));
        if (auth.status===404 || auth.status===401) return blocked(404);
        if (auth.status!==204 || auth.headers.has('set-cookie') || !auth.headers.get('cache-control')?.includes('no-store'))
          return blocked(503);
      }
      const grouped=!independent && env.SHELL_GROUP_VISIBILITY==='1';
      const window=grouped && readWindow(Date.now());
      if (grouped && !window) return blocked(503);
      const grant=independent || grouped ? {ok:true,deadline:grouped?window.deadline:expires}
        : await reserveCatalogueRead(env.READ_ADMISSION,'projection');
      if (!grant.ok) return blocked(503);
      const response=await env.SHELL_BYTES.fetch(new Request('https://private.invalid/'+page.hash,
        {redirect:'manual',signal:AbortSignal.timeout(1500)}));
      if (response.status!==200 || response.headers.has('set-cookie') ||
          response.headers.get('content-length')!==String(page.size)) return blocked(503);
      const body=await response.arrayBuffer();
      if (body.byteLength!==page.size || await hashShell(body)!==page.hash || !fresh() || Date.now()>=grant.deadline ||
          (grouped ? await env.READ_ADMISSION.getByName('catalogue-r4-projection')
            .confirmShell(generation,window.start)!==true
            : !independent && !await visibilityPermitsServing(admittedCatalogue(env.VISIBILITY,grant),generation,generation)) ||
          !fresh() || Date.now()>=grant.deadline) return blocked(503);
      return new Response(request.method==='HEAD'?null:body,{headers:{
        'Content-Type':json?'application/json; charset=utf-8':'text/html; charset=utf-8',
        ...(json?{'X-Robots-Tag':'noindex'}:{}),'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':(view || anonymousForms.includes(page.path))?'no-referrer':'strict-origin-when-cross-origin',
        ...(view===viewPaths[0]?{'X-Robots-Tag':'noindex, follow'}:{}),
        ...(owned || anonymousForms.includes(page.path)?{'X-Robots-Tag':'noindex, nofollow'}:{}),
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
        'Strict-Transport-Security':'max-age=63072000; includeSubDomains; preload',
        [independent?'X-Verdict-Build':'X-Verdict-Generation']:generation,
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; media-src 'self' https:; connect-src 'self'; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
      }});
    } catch {return blocked(503)}
  }};
}
