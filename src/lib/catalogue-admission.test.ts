import { expect, test, vi } from 'vitest';
import { catalogueAdmission } from './catalogue-admission';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, middleware as proxy } from '../middleware';
import { NextRequest } from 'next/server';

const env = {
  NODE_ENV: 'production' as const, VERCEL_ENV:'production',
  VERDICT_VISIBILITY_ENDPOINT:'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility',
  VERDICT_VISIBILITY_ACCESS:'a'.repeat(64),
};
const expected = '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
test('API panels alone require middleware, including equivalent document and RSC URLs',()=>{
  for (const url of ['/','/search','/explore','/game/demo.rsc','/profile/a','/lists/a','/developers/a',
    '/sitemap.xml','/sitemap-community.xml','/api/games/demo/achievements','/game/demo?_rsc=abcdef','/trending','/reviews']) {
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(url.startsWith('/api/'));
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

test('the API proxy enforces settled withdrawals without relying on a live ledger', async () => {
  const send = vi.fn(async () => { throw Error('No remote authorization expected'); });
  try {
    for (const [key,value] of Object.entries(env)) if (key !== 'NODE_ENV') vi.stubEnv(key,value);
    vi.stubGlobal('fetch',send);
    for (const path of ['/api/games/demo/reviews', '/api/developers/example', '/api/auth/me']) {
      const response = await proxy(new NextRequest('https://www.verdict.games' + path));
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }
    for (const path of ['/api/games/demo%2Fother/news','/api/developers/demo%2Fother']) {
      const response = await proxy(new NextRequest('https://www.verdict.games' + path));
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toContain('no-store');
    }
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('brand filenames never exempt an API request from rate limits',()=>{
  for(const url of ['/icon-32.png','/icon-192.png','/icon-512.png','/icon-maskable-512.png','/VERDICT_LOGO_main.png','/og-default.png'])
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(false);
  for(const url of ['/icon-32.png/private','/og-default.png.json','/game/icon-32.png','/api/icon-192.png','/sitemap.xml'])
    expect(unstable_doesMiddlewareMatch({config,url}),url).toBe(url.startsWith('/api/'));
});

test('production failures emit bounded categories without identities, headers, paths or exception messages',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const clock=vi.spyOn(performance,'now').mockReturnValue(2000000000000);
  const path='/developers/sensitive-path';
  const unavailable=async()=>{throw Error('private upstream value')};
  try {
    const variants=[
      [unavailable,'transport'],
      [async()=>new Response('sensitive body',{status:503}),'upstream'],
      [async()=>new Response(null,{status:204,headers:{'x-visibility-challenge':'private'}}),'proof'],
    ] as const;
    for(const [send,reason] of variants) {
      for(let n=0;n<2;n++){
        const response=await catalogueAdmission(path,env,send);
        expect(response?.status).toBe(503);
        expect(await response?.text()).toBe('Catalogue verification unavailable');
      }
      expect(warn).toHaveBeenLastCalledWith('Catalogue admission unavailable',reason);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    clock.mockReturnValue(2000000060000);
    expect((await catalogueAdmission(path,env,unavailable))?.status).toBe(503);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/sensitive|private|developers|aaaaaa/);
  } finally {
    warn.mockRestore();
    clock.mockRestore();
  }
});
