import { createClient } from '@supabase/supabase-js';
import { expect, it } from 'vitest';
import { catalogueProjection } from './catalogue-projection';
import { rankColumns } from './public-verdict-ranks';

it('round-trips the discovery page, exception and ranking columns through Supabase', async () => {
  const all = rankColumns + ',confidence,score,monetization,is_free';
  for (const fields of [rankColumns, all, all.replace(',description,', ',')]) {
    const projection = catalogueProjection(fields);
    const source = Object.fromEntries(fields.split(',').map((field,i) => [field, i]));
    Object.assign(source, { id:'one', title:'é', tags:['one','two'], genres:null,
      explore_primary_safe:false, review_count:0, is_adult:true, slug:'one' });
    const client = createClient('https://fixture.invalid', 'fixture', {
      auth:{ persistSession:false, autoRefreshToken:false },
      global:{ fetch:async input => {
        const search = new URL(String(input)).searchParams;
        const mapping = search.get('select')!.split(',').map(field => field.split(':'));
        expect(mapping.map(([,name])=>name)).toEqual(fields.split(','));
        expect(search.get('order')).toBe('id.asc');
        expect(search.get('id')).toBe('not.in.(denied)');
        const row = Object.fromEntries(mapping.reverse().map(([key,name])=>[key,source[name]]));
        expect(JSON.stringify(row).length).toBeLessThan(JSON.stringify(source).length);
        return Response.json([row],{headers:{'content-range':'0-0/1'}});
      }},
    });
    const result = await client.from('games').select(projection.select,{count:'exact'})
      .not('id','in','(denied)').order('id');
    expect(result.error).toBeNull();
    expect(result.count).toBe(1);
    expect(projection.decode(result.data)).toStrictEqual([source]);
  }
});

it('rejects incomplete, unexpected or inherited evidence before caching', () => {
  const p = catalogueProjection('id,is_adult');
  for (const rows of [null, {}, [null], [{a:1}], [{a:1,b:undefined}],
    [{a:1,c:false}], [{a:1,b:false,c:2}], [Object.create({a:1,b:false})]])
    expect(()=>p.decode(rows)).toThrow(/catalogue/);
  expect(p.decode([])).toEqual([]);
  for (const fields of ['id,id', '', '*,title', 'id,__proto__','id,a:title'])
    expect(()=>catalogueProjection(fields)).toThrow(/columns/);
});
