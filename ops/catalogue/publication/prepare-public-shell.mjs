import { hashShell, publicShell } from '../edge/public-shell.mjs';

// For the isolated renderer only. No upload, signing or production bindings.
// Keep the byte store private and publish a pin only for a complete pair.
export async function preparePublicShell({generation, certificateExpires, issued, render}) {
  const pages=[], files=new Map();
  for (const path of ['/','/explore?type=all-time&sort=rating']) {
    const {response, sourceGeneration, validUntil, complete}=await render(path);
    if (complete!==true || sourceGeneration!==generation || !Number.isSafeInteger(validUntil) ||
        response.status!==200 || response.redirected || response.headers.has('set-cookie') ||
        !/^text\/html(?:;|$)/i.test(response.headers.get('content-type')??'')) throw Error('Unqualified document');
    const bytes=new Uint8Array(await response.arrayBuffer());
    const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    // Partial rail failures still return a usable 200. Do not make that
    // degraded response the next public snapshot.
    if (path==='/') {
      const slides=new Set(Array.from(html.matchAll(/aria-label="Go to slide (\d+):/g),m=>Number(m[1])));
      if (html.includes('Some game collections are temporarily unavailable') ||
          Array.from({length:13},(_,i)=>i+1).some(i=>!slides.has(i))) throw Error('Incomplete homepage');
    } else if (/The game catalogue is temporarily unavailable|Results are unavailable for these filters|No games match these filters/.test(html)) {
      throw Error('Incomplete ranking');
    }
    if (!html.includes('href="https://yogeshv.me"') || !html.includes('</html>') ||
        !html.includes('href="/game/') || html.includes('NEXT_HTTP_ERROR_FALLBACK')) throw Error('Missing public content');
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
