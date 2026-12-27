import { expect, test, vi } from 'vitest';
import { catalogueAdmission } from './catalogue-admission';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, proxy } from '../proxy';
import { NextRequest } from 'next/server';

const env = {
  NODE_ENV: 'production' as const, VERCEL_ENV:'production',
  VERDICT_VISIBILITY_ENDPOINT:'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility',
  VERDICT_VISIBILITY_ACCESS:'a'.repeat(64),
};
const expected = '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
test('covers aggregate pages, aliases, RSC, panels, sitemap and nested paths before routing',()=>{
  for (const url of ['/','/search','/explore','/game/demo.rsc','/profile/a','/lists/a','/developers/a',
    '/sitemap.xml','/sitemap-community.xml','/api/games/demo/achievements','/game/demo?_rsc=abcdef','/trending','/reviews']) {
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(true);
  }
  expect(unstable_doesMiddlewareMatch({config,url:'/_next/static/a.js'})).toBe(false);
});
test('a correct proof received after the two second timeout cannot authorize a catalogue read',async()=>{
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal);
  try {
    const result = await catalogueAdmission('/',env,async (_url,init)=>{
      const challenge = new Headers(init?.headers).get('X-Visibility-Challenge')!;
      controller.abort();
      return new Response(null,{status:204,headers:{
        'X-Visibility-Challenge':challenge,'X-Visibility-Epoch':'4',
        'X-Visibility-Exclusions':expected,'Cache-Control':'private, no-store',
      }});
    });
    expect(timeout).toHaveBeenCalledWith(2000);
    expect(result?.status).toBe(503);
    expect(result?.headers.get('cache-control')).toBe('private, no-store');
  } finally {
    timeout.mockRestore();
  }
});

test('security decisions do not depend on the age of a metadata snapshot',async()=>{
  const send = vi.fn(async (_url: string | URL | Request,init?: RequestInit)=>{
    expect(init?.cache).toBe('no-store');
    expect(init?.redirect).toBe('error');
    expect(init?.credentials).toBe('omit');
    const challenge=new Headers(init?.headers).get('X-Visibility-Challenge')!;
    return new Response(null,{status:204,headers:{'X-Visibility-Challenge':challenge,
      'X-Visibility-Epoch':'4','X-Visibility-Exclusions':expected,'Cache-Control':'private, no-store'}});
  });
  expect(await catalogueAdmission('/',env,send)).toBeNull();
  const old=await send.mock.results[0].value;
  for(const [name,value] of [['X-Visibility-Epoch','5'],['X-Visibility-Exclusions','0'.repeat(64)],
    ['X-Visibility-Challenge','replayed'],['Set-Cookie','invalid'],['cache-control','public']]){
    const r=await catalogueAdmission('/',env,async(url,init)=>{
      const response=await send(url,init);
      response.headers.set(name,value);
      return response;
    });
    expect(r?.status).toBe(503);
    expect(r?.headers.get('cache-control')).toContain('no-store');
  }
  expect((await catalogueAdmission('/',env,async()=>old))?.status).toBe(503);
});
test('rejects missing configuration, outages and untrusted endpoints, keeps auth and policy reachable',async()=>{
  const send=vi.fn(async()=>{throw Error('offline');});
  for(const pathname of ['/api/auth/me','/privacy','/about']) expect(await catalogueAdmission(pathname,env,send)).toBeNull();
  for(const url of ['', 'https://example.com/internal/visibility', env.VERDICT_VISIBILITY_ENDPOINT.replace('withdrawal-ledger-rehearsal','source-mutation')]){
    expect((await catalogueAdmission('/',{...env,VERDICT_VISIBILITY_ENDPOINT:url},send))?.status).toBe(503);
  }
  expect((await catalogueAdmission('/', { NODE_ENV:'production', VERCEL:'1' }, send))?.status).toBe(503);
  expect((await catalogueAdmission('/', { NODE_ENV:'production', VERCEL_ENV:'preview' }, send))?.status).toBe(503);
  expect(send).not.toHaveBeenCalled();
  expect((await catalogueAdmission('/calendar',env,send))?.status).toBe(503);
});

test('the proxy enforces admission before passing HTML, RSC, metadata and APIs to Next caches', async () => {
  const send = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const challenge = new Headers(init?.headers).get('x-visibility-challenge')!;
    return new Response(null, { status: 204, headers: {
      'X-Visibility-Challenge': challenge, 'X-Visibility-Epoch': '5',
      'X-Visibility-Exclusions': expected, 'Cache-Control': 'private, no-store',
    } });
  });
  try {
    for (const [k,v] of Object.entries(env)) if (k !== 'NODE_ENV') vi.stubEnv(k,v);
    vi.stubGlobal('fetch',send);
    const paths = ['/', '/game/demo', '/game/demo?_rsc=1', '/developers/demo', '/game/demo.rsc',
      '/api/games/demo/reviews', '/search', '/explore', '/lists/a', '/sitemap.xml', '/sitemap-community.xml'];
    for (const path of paths) {
      const req = new NextRequest('https://www.verdict.games' + path, {
        method: path === '/game/demo' ? 'HEAD' : 'GET',
        headers: path.includes('_rsc=') ? { RSC: '1' } : {},
      });
      const response = await proxy(req);
      expect(response.status, path).toBe(503);
      expect(response.headers.has('x-middleware-next')).toBe(false);
      for (const key of ['cache-control', 'cdn-cache-control', 'vercel-cdn-cache-control']) {
        expect(response.headers.get(key)).toContain('no-store');
      }
    }
    expect(send).toHaveBeenCalledTimes(paths.length);
    for (const path of ['/about', '/api/auth/me', '/privacy']) {
      const r = await proxy(new NextRequest('https://www.verdict.games' + path));
      expect(r.headers.get('x-middleware-next')).toBe('1');
    }
    expect(send).toHaveBeenCalledTimes(paths.length);
    send.mockImplementationOnce(async (_url, init) => new Response(null, {
      status: 204, headers: {
        'X-Visibility-Challenge': new Headers(init?.headers).get('X-Visibility-Challenge')!,
        'X-Visibility-Epoch': '4', 'X-Visibility-Exclusions': expected, 'Cache-Control': 'private, no-store',
      },
    }));
    const approved = await proxy(new NextRequest('https://www.verdict.games/'));
    expect(approved.headers.get('x-middleware-next')).toBe('1');
    expect(send).toHaveBeenCalledTimes(paths.length + 1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('only exact public brand files bypass the visibility lookup',()=>{
  for(const url of ['/icon-32.png','/icon-192.png','/icon-512.png','/icon-maskable-512.png','/VERDICT_LOGO_main.png','/og-default.png'])
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(false);
  for(const url of ['/icon-32.png/private','/og-default.png.json','/game/icon-32.png','/api/icon-192.png','/sitemap.xml'])
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(true);
});

test('history HEAD verifies the current revision without rendering or caching the destination',async()=>{
  const send = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
    new Response(null,{status:204,headers:{
      'X-Visibility-Challenge':new Headers(init?.headers).get('X-Visibility-Challenge')!,
      'X-Visibility-Epoch':'4','X-Visibility-Exclusions':expected,'Cache-Control':'private, no-store',
    }}));
  try {
    vi.stubGlobal('fetch',send);
    for(const [key,value] of Object.entries(env)) vi.stubEnv(key,value);
    const nonce = 'e164b603-e81c-4ce1-89d7-926fb97ca924';
    const probe=()=>proxy(new NextRequest('https://www.verdict.games/game/edenwound',{
      method:'HEAD', headers:{'X-Verdict-History':nonce},
    }));
    const r=await probe();
    expect(r.status).toBe(204);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.headers.get('x-verdict-revision')).toBe('4.'+expected);
    expect(r.headers.get('x-verdict-history')).toBe(nonce);
    expect(r.headers.has('x-middleware-next')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockRejectedValueOnce(Error('unavailable'));
    const refused=await probe();
    expect(refused.status).toBe(503);
    expect(refused.headers.has('x-verdict-revision')).toBe(false);
    expect(refused.headers.has('x-verdict-history')).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
