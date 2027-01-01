import { packSnapshot, unpackSnapshot } from './discovery-codec';
import { expect, it, vi } from 'vitest';
import { buildDiscoveryIndex, selectDiscoveryPage } from './public-discovery-index.mjs';

const games = Array.from({length:60}, (_,i) => ({
  id:'a0000000-0000-4000-8000-'+String(i).padStart(12,'0'), slug:'game-'+i, title:'Game '+i,
  publisher:i%2?'Publisher':'Other', developer:'Studio', release_date:'2022-10-01', release_status:'released',
  score:90, verdict_score:99-i/2, confidence:80, is_provisional:false, explore_primary_safe:true,
  genres:['Action'], tags:['Strategy'], platforms:['PlayStation 4'], monetization:'Paid', cover_image:'/cover.webp',
  review_count:900+i*10, igdb_id:3000+i,
}));
const evidence = new Map(games.map((g,i)=>[g.id,{source:'igdb',slug:g.slug,providerId:g.igdb_id+(i===11?1:0),modes:['co-op']}]));
const day='2026-12-22';
const build = (rows=games)=>buildDiscoveryIndex(rows,evidence,day);
const index=JSON.parse(JSON.stringify(build()));
const select=(query:string, snapshot=index)=>selectDiscoveryPage(snapshot,new URLSearchParams(query));

it('intersects exact provider mode evidence, genre tags, price, year, company and platform families',()=>{
  const result=select('sort=most-reviewed&mode=co-op&fromYear=2021&toYear=2023&developer=Studio&publisher=Publisher&minScore=90&minReviews=1000&genre=Strategy&monetization=Paid&platform=PlayStation+5');
  expect(result.items).toEqual([17,15,13].map(i=>({id:games[i].id,slug:games[i].slug})));
  expect(result).toMatchObject({hasMore:false,total:3,totalIsExact:false,page:1,pageSize:24});
  expect(select('sort=hidden-gems&year=2022').total).toBe(10);
  expect(select('sort=highest-rated&genre=Action&year=2021').total).toBe(0);
  expect(select('sort=catalogue-rank&minReviews=1000').items[0].slug).toBe('game-10');
});

it('supports all pages without duplicate or missing identities in either order',()=>{
  for(const sort of ['highest-rated','most-reviewed','catalogue-rank&minReviews=100']){
    const query='sort='+sort;
    const a=select(query);
    const b=select(query+'&page=2&after='+a.nextCursor);
    const c=select(query+'&page=3&after='+b.nextCursor);
    for(const page of [a,b,c]) expect(page.matchedCount).toBe(games.length);
    const slugs=games.map(g=>g.slug);
    expect([...a.items,...b.items,...c.items].map(g=>g.slug)).toEqual(sort==='most-reviewed'?slugs.reverse():slugs);
    expect(c.hasMore).toBe(false);
    expect(c.nextCursor).toBeUndefined();
    expect(c.previousCursor).toBe(a.nextCursor);
    expect(select(query+'&page=2&after='+c.previousCursor).items).toEqual(b.items);
  }
});

it('rejects cursors after a change in query, offset, snapshot or rank space',()=>{
  const query='sort=highest-rated';
  const cursor=select(query).nextCursor;
  const next=query+'&page=2&after='+cursor;
  expect(()=>select(next+'&minScore=85')).toThrow('cursor');
  expect(()=>select(next.replace('page=2','page=3'))).toThrow('cursor');
  expect(()=>select(next.replace('.24','.26'))).toThrow('cursor');
  expect(()=>select(next,build(games.slice(0,-1)))).toThrow('cursor');
  expect(()=>select(query+'&page=2&after='+'a'.repeat(64)+'.24')).toThrow('cursor');
});

it('rejects invalid input, duplicate identities and unsupported mode evidence',()=>{
  expect(()=>select('sort=catalogue-rank&mode=multiplayer')).toThrow('facet');
  expect(()=>select('sort=highest-rated&sort=most-reviewed')).toThrow('query');
  expect(()=>select('sort=highest-rated&owner=unknown')).toThrow('query');
  expect(()=>select('sort=highest-rated&minScore=0')).toThrow('query');
  expect(()=>select('sort=verdict-250')).toThrow('query');
  expect(()=>build([{...games[0],slug:games[1].slug},...games.slice(1)])).toThrow('identity');
});

it('skips one unusable address without losing the index',()=>{
  const warn = vi.spyOn(console,'warn').mockImplementation(()=>{});
  const index = build([{...games[0],slug:'project_hel'},...games.slice(1)]);
  expect(index.rows).toHaveLength(games.length-1);
  expect(index.rows.some((row:{slug:string})=>row.slug==='project_hel')).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it('preserves discovery cursor continuation and all page results after compression', () => {
  const first = build();
  const restored = unpackSnapshot(packSnapshot(first)!);
  expect(restored).toStrictEqual(first);
  const query = new URLSearchParams('sort=highest-rated');
  const next = selectDiscoveryPage(first,query).nextCursor;
  expect(next).toBeTruthy();
  query.set('page','2');
  query.set('after',String(next));
  expect(selectDiscoveryPage(restored,query)).toStrictEqual(selectDiscoveryPage(first,query));
});

it('weights the full pool before filtering and carries score proof through the cache',()=>{
 const rows=games.map((g,i)=>({...g,steam_app_id:i+1,steam_total_count:i===1?200000:g.review_count}));
 const weighted=buildDiscoveryIndex(rows,evidence,day,new Map(),true);
 const saved=unpackSnapshot(packSnapshot(weighted)!);
 const top=select('sort=highest-rated',saved);
 expect(top.items[0].id).toBe(rows[1].id);
 expect(select('sort=catalogue-rank&mode=co-op',saved).items[0].id).toBe(rows[1].id);
 expect(saved.rankProof[rows[1].id].slice(1)).toEqual([rows[1].verdict_score,rows[1].review_count]);
 expect(rows[0].verdict_score).toBe(99);
});
