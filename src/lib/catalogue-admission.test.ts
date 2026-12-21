import { expect, test, vi } from 'vitest';
import { catalogueAdmission } from './catalogue-admission';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config } from '../proxy';

const env = {
  NODE_ENV: 'production' as const, VERCEL_ENV:'production',
  VERDICT_VISIBILITY_ENDPOINT:'https://verdictgames-fixture.yogeshvadivel456.workers.dev/internal/visibility',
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
  for(const url of ['', 'https://example.com/internal/visibility']){
    expect((await catalogueAdmission('/',{...env,VERDICT_VISIBILITY_ENDPOINT:url},send))?.status).toBe(503);
  }
  expect(send).not.toHaveBeenCalled();
  expect((await catalogueAdmission('/calendar',env,send))?.status).toBe(503);
});
