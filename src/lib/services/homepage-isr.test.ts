import {expect, test} from 'vitest';
import type {HomepageData} from './homepage';
import {requireCompleteHome} from './homepage-isr';

test('an incomplete refresh cannot replace the complete anonymous page', () => {
  const hero = Array.from({length:13}, (_, i) => ({id:String(i)})) as HomepageData['hero'];
  const data = {hero, trending:hero, newReleases:hero, recommendations:hero, topRated:hero, deals:[]};
  const result = {data, degraded:false};
  const anticipated = {data:[{}], degraded:false};
  expect(() => requireCompleteHome(result,anticipated)).not.toThrow();
  expect(() => requireCompleteHome({...result,degraded:true},anticipated)).toThrow();
  expect(() => requireCompleteHome(result,{...anticipated,degraded:true})).toThrow();
  expect(() => requireCompleteHome(result,{...anticipated,data:[]})).toThrow();
  for (const key of ['trending','newReleases','recommendations','topRated','hero']) {
    expect(() => requireCompleteHome({data:{...data,[key]:[]},degraded:false},anticipated)).toThrow();
  }
  const duplicate = [...hero.slice(0,12),hero[0]];
  expect(() => requireCompleteHome({data:{...data,hero:duplicate},degraded:false},anticipated)).toThrow();
});

test('Vercel Home requires explicit opt-in in either hosted environment',async()=>{
  const {verifiedVercelHome}=await import('./homepage-isr');
  for(const VERCEL_ENV of ['production','preview','development','']){
    const env={NODE_ENV:'production' as const,VERCEL_ENV};
    expect(verifiedVercelHome(env)).toBe(false);
    expect(verifiedVercelHome({...env,VERDICT_VERIFIED_HOME:'1'})).toBe(['production','preview'].includes(VERCEL_ENV));
  }
});
