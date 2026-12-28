import { expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { brotliCompressSync } from 'node:zlib';
import { packSnapshot, unpackSnapshot } from './discovery-codec';

const value = {
  revision:'e'.repeat(64), witnesses:['highest-rated-v2'],
  rows:[0,1].map(i=>({
    id:String(i),slug:'review-'+i,publisher:'日本語',year:'2024',score:i===0?0:null,
    postings:[['platform','pc'],['genre','pc'],['chart','最高',Number.MAX_SAFE_INTEGER-i]],
  })),
  browse:[0,1],upcoming:[1],years:{'all:All':[2024]},
  studios:[{name:'日本語',slug:'example',count:2,sample:'review-1'}],
};
it('preserves the complete index and ranks across cache versions',()=>{
  const packed=packSnapshot(value)!;
  expect(packed.startsWith('b1.')).toBe(true);
  expect(unpackSnapshot(packed)).toStrictEqual(value);
  expect(unpackSnapshot(gzipSync(JSON.stringify(value)).toString('base64'))).toStrictEqual(value);
  expect(packSnapshot({...value,rows:[]})).toBeNull();
});

it('rejects truncation, invalid references, damaged payloads and oversized frames',()=>{
  const packed=packSnapshot(value)!;
  for(const bad of [packed.slice(0,-4),'b1.'+'0'.repeat(64)+packed.slice(67),'b2.'+packed.slice(3),'x'.repeat(1500001)]){
    expect(()=>unpackSnapshot(bad)).toThrow();
  }
  for(const ref of [1,-1,'0',[0,0],[0,1,2],[0,'1']]){
    const bytes=brotliCompressSync(Buffer.from(JSON.stringify({values:[['genre','a']],rows:[['id','slug','','',1,[ref]]]})));
    const digest=createHash('sha256').update(bytes).digest('hex');
    expect(()=>unpackSnapshot('b1.'+digest+'.'+bytes.toString('base64'))).toThrow('reference');
  }
});
