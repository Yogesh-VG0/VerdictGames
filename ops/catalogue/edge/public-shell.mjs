import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';
import { reserveCatalogueRead } from './read-admission.mjs';

const routes = new Set(['/', '/explore?type=all-time&sort=rating']);
const digest = /^[a-f0-9]{64}$/;
const origin = 'https://www.verdict.games';
const blocked = status => new Response(null,{status,headers:{
  'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store','X-Robots-Tag':'noindex'
}});
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
export const hashShell = async bytes => hex(await crypto.subtle.digest('SHA-256',bytes));
const privateHeaders = ['authorization','cookie','rsc','next-router-prefetch','next-router-state-tree',
  'next-router-segment-prefetch','next-url','next-action','x-middleware-prefetch','x-verdict-publication-projection',
  'range','if-none-match','if-modified-since','x-http-method-override','origin'];

// Only called with a release bound at build time. Pin the hash of the entire
// shell manifest separately from the active signed catalogue generation.
// SHELL_BYTES must be private (never a public static asset directory).
export function publicShell(release) {
  const encoded = JSON.stringify(release);
  const { generation, issued, expires, pages } = JSON.parse(encoded);
  if (!digest.test(generation) || !Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
      expires<=issued || expires-issued>300000 || !Array.isArray(pages) || !pages.length ||
      pages.some(p=>!routes.has(p.path)||!digest.test(p.hash)||!Number.isInteger(p.size)||p.size<1||p.size>1048576) ||
      new Set(pages.map(p=>p.path)).size!==pages.length) throw Error('Invalid public release');
  let pin;
  return {async fetch(request,env) {
    const url=new URL(request.url);
    if (url.origin!==origin || url.pathname.startsWith('/__shell/')) return blocked(404);
    const page=pages.find(p=>origin+p.path===url.href);
    if (!page || !['GET','HEAD'].includes(request.method) || privateHeaders.some(k=>request.headers.has(k)) ||
        !request.headers.get('accept')?.split(',').some(v=>v.trim()==='text/html')) return env.APP.fetch(request);
    const fresh=()=>issued<=Date.now() && Date.now()<expires &&
      env.PUBLIC_CATALOGUE_GENERATION===generation && env.READ_ADMISSION_GENERATION===generation;
    try {
      if (!fresh() || env.PUBLIC_SHELL_MANIFEST!==await (pin??=hashShell(new TextEncoder().encode(encoded)))) return blocked(503);
      const grant=await reserveCatalogueRead(env.READ_ADMISSION,'projection');
      if (!grant.ok) return blocked(503);
      const response=await env.SHELL_BYTES.fetch(new Request('https://private.invalid/'+page.hash,
        {redirect:'manual',signal:AbortSignal.timeout(1500)}));
      if (response.status!==200 || response.headers.has('set-cookie') ||
          response.headers.get('content-length')!==String(page.size)) return blocked(503);
      const body=await response.arrayBuffer();
      if (body.byteLength!==page.size || await hashShell(body)!==page.hash || !fresh() || Date.now()>=grant.deadline ||
          !await visibilityPermitsServing(env.VISIBILITY,generation,generation) ||
          !fresh() || Date.now()>=grant.deadline) return blocked(503);
      return new Response(request.method==='HEAD'?null:body,{headers:{
        'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','CDN-Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin-when-cross-origin',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
        'Strict-Transport-Security':'max-age=63072000; includeSubDomains; preload',
        'X-Verdict-Generation':generation,
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; media-src 'self' https:; connect-src 'self'; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
      }});
    } catch {return blocked(503)}
  }};
}
