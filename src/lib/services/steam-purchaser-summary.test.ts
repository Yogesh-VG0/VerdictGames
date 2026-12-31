import {expect,it,vi} from 'vitest';
import {collectPurchaserSummary,purchaserSummary} from './steam-purchaser-summary';

const row={id:'7ccd3c11-2d98-482d-a313-09827119f2fc',slug:'age-of-empires-iii-definitive-edition',steam_app_id:933110};
const sample={total_reviews:7,total_positive:5,total_negative:2,review_score_desc:'Positive'};
const respond=(summary=sample)=>vi.fn(async()=>Response.json({response:{reviews:[{text:'private'}],query_summary:summary}}));
it('uses a verified aggregate without storing individual review payloads',async()=>{
  const request=respond();
  const summary=await collectPurchaserSummary(933110,request);
  expect(summary).toMatchObject({scope:'all-languages',purchase:'steam',total:7,positive:5,negative:2});
  expect(summary).not.toHaveProperty('reviews');
  const [address]=request.mock.calls[0] as unknown as [string];
  expect(JSON.parse(new URL(address).searchParams.get('input_json')!)).toMatchObject({appid:933110,languages:['all'],purchase_type:1,num_per_page:1});
  await expect(collectPurchaserSummary(933110,respond({...sample,total_negative:3}))).rejects.toThrow();
  expect(await purchaserSummary(row,async()=>summary)).toEqual(summary);
  const expired=async()=>({...summary,observedAt:Date.now()-86401000});
  expect(await purchaserSummary(row,expired,async()=>summary)).toEqual(summary);
  expect(await purchaserSummary(row,expired,async()=>{throw Error('provider')})).toBeUndefined();
  const refresh=vi.fn(async()=>summary);
  expect(await purchaserSummary(row,async()=>({...summary,appId:1}),refresh)).toBeUndefined();
  expect(refresh).not.toHaveBeenCalled();
});
it('rejects mismatched identities before access and tolerates a provider outage',async()=>{
  const read=vi.fn(async()=>{throw Error('timeout')});
  for(const change of [{id:'wrong'},{slug:'wrong'},{steam_app_id:1}])
    expect(await purchaserSummary({...row,...change},read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(await purchaserSummary(row,read)).toBeUndefined();
});
it('accepts a reviewed PC edition even when its purchaser count decreased',async()=>{
  const fallGuys={id:'01eec4e0-f16c-4e0c-bc84-0d98702d1a0a',slug:'fall-guys-ultimate-knockout',steam_app_id:1097150};
  const summary=await collectPurchaserSummary(1097150,respond());
  const get=vi.fn(async()=>summary);
  expect(await purchaserSummary(fallGuys,get)).toMatchObject({appId:1097150,total:7});
  for(const change of [{id:row.id},{slug:row.slug},{steam_app_id:933110}])
    expect(await purchaserSummary({...fallGuys,...change},get)).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

it('admits only a visible, single Steam owner and verifies the saved aggregate',async()=>{
  const {refreshReference} = await import('../../../scripts/lib/purchaser-reference.mjs');
  const value=await collectPurchaserSummary(933110,respond(sample));
  let conflict=false;
  let writes=0;
  const tx=Object.assign(async (parts:TemplateStringsArray)=>{
    const query=parts.join('?');
    if(query.includes('FOR SHARE') && query.includes('public.games')) return [{...row,is_adult:false}];
    if(query.includes('game_sources')) return conflict ? [] : [{game_id:row.id}];
    if(query.includes('AND NOT is_adult')) return [row];
    if(query.includes('INSERT INTO public.gx_cache')) {writes++;return [{payload:value}];}
    return [];
  },{json:JSON.stringify});
  const db={begin:(fn:(t:typeof tx)=>unknown)=>fn(tx)};
  expect(await refreshReference(db,()=>false)).toBe('deferred');
  expect(await refreshReference(db,()=>true,async()=>value)).toBe('saved');
  expect(await refreshReference(db,()=>true,async()=>{conflict=true;return value;})).toBe('blocked');
  expect(writes).toBe(1);
});
