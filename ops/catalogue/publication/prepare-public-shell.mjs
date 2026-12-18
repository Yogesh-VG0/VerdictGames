import {verifyPublicBytes} from './public-build-credentials.mjs';
import { hashShell, publicShell, discoveryDocument, applicationPaths, anonymousForms, viewPaths, cataloguePaths } from '../edge/public-shell.mjs';

// For the isolated renderer only. No upload, signing or production bindings.
// Keep the byte store private and publish a pin only for a complete pair.
export async function preparePublicShell({generation, certificateExpires, issued, render, paths=cataloguePaths.slice(0,2)}) {
  const pages=[], files=new Map();
  if (!Array.isArray(paths) || paths.length>cataloguePaths.length+32 || !cataloguePaths.slice(0,2).every(path=>paths.includes(path)) ||
      new Set(paths).size!==paths.length || paths.some(path=>!cataloguePaths.includes(path) && !discoveryDocument(path))) throw Error('Unsupported public path');
  for (const path of paths) {
    const json=discoveryDocument(path);
    const {response, sourceGeneration, validUntil, complete, publicRequest}=await render(path);
    if (complete!==true || sourceGeneration!==generation || !Number.isSafeInteger(validUntil) ||
        response.status!==200 || response.redirected || response.headers.has('set-cookie') ||
        (json && (publicRequest!==path || /private|no-store/i.test(response.headers.get('cache-control')??''))) ||
        !(json ? /^application\/json(?:;|$)/i : /^text\/html(?:;|$)/i).test(response.headers.get('content-type')??'')) throw Error('Unqualified document');
    const bytes=await readDocument(response);
    verifyPublicBytes(bytes);
    const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (json) {
      const lifetime=/(?:^|,)\s*s-maxage=(\d+)\s*(?:,|$)/i.exec(response.headers.get('cache-control')??'');
      if (!lifetime || Number(lifetime[1])*1000<validUntil-issued ||
          /private|no-store|no-cache/i.test(['cache-control','cdn-cache-control','cloudflare-cdn-cache-control','vercel-cdn-cache-control']
            .map(key=>response.headers.get(key)).join(','))) throw Error('Uncacheable discovery response');
      const {success,data}=JSON.parse(html);
      const search=path.startsWith('/api/search');
      const total=search?data?.total:data?.count;
      if (success!==true || !Array.isArray(data?.items) || data.degraded || data.notice ||
          data.page!==1 || !Number.isSafeInteger(total) || total<data.items.length ||
          !Number.isSafeInteger(data.pageSize) || data.pageSize<1 || data.pageSize>40 ||
          !data.items.length || data.items.length>data.pageSize ||
          (search ? typeof data.hasMore!=='boolean' : typeof data.hasNext!=='boolean' || data.source!=='catalogue') ||
          data.items.some(item=>!item?.slug || !(search?item.id:item.catalogueId)) ||
          new Set(data.items.map(item=>search?item.id:item.catalogueId)).size!==data.items.length)
        throw Error('Incomplete discovery response');
    } else {
      // Partial rail failures still return a usable 200. Do not make that
      // degraded response the next public snapshot.
      if (path==='/') {
        const slides=new Set(Array.from(html.matchAll(/aria-label="Go to slide (\d+):/g),m=>Number(m[1])));
        if (html.includes('Some game collections are temporarily unavailable') ||
            Array.from({length:13},(_,i)=>i+1).some(i=>!slides.has(i))) throw Error('Incomplete homepage');
      } else if (/Some release sources are unavailable|temporarily unavailable|The game catalogue is temporarily unavailable|Results are unavailable for these filters|No games match these filters/.test(html)) {
        throw Error('Incomplete ranking');
      }
      if (!html.includes('href="https://yogeshv.me"') || !html.includes('</html>') ||
          !html.includes('href="/game/') || html.includes('NEXT_HTTP_ERROR_FALLBACK')) throw Error('Missing public content');
    }
    const hash=await hashShell(bytes);
    if (files.has(hash)) throw Error('Duplicate document');
    files.set(hash,bytes);
    pages.push({path,hash,size:bytes.byteLength,validUntil});
  }
  const expires=Math.min(issued+300000,certificateExpires,...pages.map(p=>p.validUntil));
  const manifest={generation,issued,expires,pages};
  publicShell(manifest);
  return {manifest,files,pin:await hashShell(new TextEncoder().encode(JSON.stringify(manifest)))};
}


// Reject unexpectedly large or unbounded responses before materializing them.
async function readDocument(response) {
  if (!response.body) throw Error('Empty document');
  const reader=response.body.getReader(), parts=[];
  let size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>1048576) {
      await reader.cancel();
      throw Error('Oversized document');
    }
    parts.push(value);
  }
  const result=new Uint8Array(size);
  let offset=0;
  for (const part of parts) {result.set(part,offset);offset+=part.length}
  return result;
}

// A separate offline render with networking denied. Never put account,
// community lists, catalogue rows or server-fetched records in this pack.
export async function prepareApplicationShell({build,issued,render,includeForms=false,includeViews=false}) {
  const pages=[],files=new Map();
  for (const path of includeViews ? [...applicationPaths,...anonymousForms,...viewPaths] : includeForms ? [...applicationPaths,...anonymousForms] : applicationPaths) {
    const {response,upstreamRequests}=await render(path);
    if (upstreamRequests!==0 || response.status!==200 || response.redirected ||
        response.headers.has('set-cookie') || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type')??''))
      throw Error('Non-static application document');
    const bytes=await readDocument(response);
    verifyPublicBytes(bytes);
    const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (!html.includes('href="https://yogeshv.me"') || !html.includes('</html>') ||
        /href="\/(?:game|developers|profile|lists)\/|NEXT_HTTP_ERROR_FALLBACK|temporarily unavailable/i.test(html))
      throw Error('Unexpected application content');
    const view=viewPaths.indexOf(path);
    if (path==='/settings' && !html.includes('Please sign in to edit your profile.'))
      throw Error('Expected anonymous settings document');
    if (view>=0 && !html.includes('data-offline-view="'+['search','genre','owned'][view]+'"'))
      throw Error('Missing neutral document');
    if ((anonymousForms.includes(path) || view===2) && !/<meta[^>]*name="robots"[^>]*content="noindex,\s*nofollow"/i.test(html))
      throw Error('Missing form privacy metadata');
    const hash=await hashShell(bytes);
    if (files.has(hash)) throw Error('Duplicate application document');
    files.set(hash,bytes);
    pages.push({path,hash,size:bytes.length});
  }
  const manifest={kind:'application',generation:build,issued,expires:issued+86400000,pages};
  publicShell(manifest);
  return {manifest,files,pin:await hashShell(new TextEncoder().encode(JSON.stringify(manifest)))};
}
