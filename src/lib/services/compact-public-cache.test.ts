import { expect, it } from 'vitest';
import { decodePublic, encodePublic } from './compact-public-cache';

it('preserves ordinary JSON values, including empty and null results',()=>{
  for (const value of [null,false,[],0,'', {gzip:'not an envelope'}]) {
    expect(decodePublic(encodePublic(value))).toEqual(value);
  }
});

it('bounds expansion, rejects damaged data and round-trips Unicode',()=>{
  const value=Array.from({length:400},(_,i)=>({id:i,title:'Café — 旅',genres:['Action','RPG']}));
  const stored=encodePublic(value);
  expect(stored).toHaveProperty('gzip');
  expect(decodePublic(stored)).toEqual(value);
  expect(JSON.stringify(stored).length).toBeLessThan(8192);
  expect(()=>decodePublic({gzip:'not-valid'})).toThrow();
  expect(()=>encodePublic('a'.repeat(2*1024*1024))).toThrow();
});
