import {beforeEach,describe,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({snapshot:vi.fn(),rows:[] as Record<string,unknown>[],error:null as unknown}));
vi.mock('@/lib/catalogue-withdrawal-fallback',()=>({
  withdrawnCatalogueFallback:(path:string)=>path==='/game/withdrawn-test' ? new Response(null,{status:404}) : null,
}));
vi.mock('./community-ranking',()=>({readCommunityRanking:state.snapshot}));
vi.mock('@/lib/supabase/public',()=>({getPublicSupabase:()=>({from:()=>{
  const query:Record<string,unknown>={};for(const name of ['select','in','abortSignal'])query[name]=()=>query;
  query.then=(resolve:(value:unknown)=>unknown)=>Promise.resolve({data:state.rows,error:state.error}).then(resolve);return query;
}})}));
import {loadProviderRanking} from './provider-explore';
const game=(id:number)=>({id,name:`Game ${id}`,slug:`game-${id}`,released:'2025-01-01',tba:false,added:100-id,rating:4,ratings_count:200,background_image:'https://media.rawg.io/image.jpg',added_by_status:{},tags:[],genres:[],platforms:[{platform:{name:id%2?'PC':'PlayStation 5'}}]});
describe('RAWG default ranking and public boundaries',()=>{
  beforeEach(()=>{state.rows=[];state.error=null;state.snapshot.mockReset();state.snapshot.mockResolvedValue({results:Array.from({length:250},(_,i)=>game(i+1)),fetchedAt:new Date().toISOString()});});
  it.each(['all-time','popular-in-year'] as const)('excludes withdrawn provider and canonical paths before paging %s',async type=>{
    state.snapshot.mockResolvedValue({results:[{...game(1),slug:'withdrawn-test'},game(2),game(3),game(4)],fetchedAt:new Date().toISOString()});
    state.rows=[{rawg_id:2,slug:'withdrawn-test',title:'Game 2',release_status:'released'}];
    const page=await loadProviderRanking(type,2025,1,1,'','2026-11-18');
    expect(page.count).toBe(2);
    expect(page.items.map(row=>row.slug)).toEqual(['game-3']);
    expect(page.hasNext).toBe(true);
    if(type==='all-time')expect(page.items[0].rank).toBe(3);
    const filtered=await loadProviderRanking(type,2025,1,20,'PlayStation 5','2026-11-18');
    expect(filtered.count).toBe(1);
    expect(filtered.items.map(row=>row.slug)).toEqual(['game-4']);
  });
  it('preserves provider order rather than re-sorting by Steam reviews or raw average',async()=>{
    const result=await loadProviderRanking('all-time',0,1,20,'','2026-11-18');
    expect(result.items.map(row=>row.rawgId)).toEqual(Array.from({length:20},(_,i)=>i+1));expect(result.items[0]).toMatchObject({rank:1,metricSource:'rawg',ratingsCount:200});
  });
  it.each([20,40])('keeps all 250 original positions across %i-card pages and platforms',async size=>{
    for(const platform of ['','PC','PlayStation 5']){
      const positions:number[]=[];
      let page=1;
      while(page<=13){
        const result=await loadProviderRanking('all-time',0,page++,size,platform,'2026-11-18');
        expect(result.source).toBe('rawg');
        for(const item of result.items) {
          expect(item.rank).toBe(item.rawgId);
          positions.push(item.rank!);
        }
        if(!result.hasNext)break;
      }
      expect(positions).toEqual(Array.from({length:250},(_,i)=>i+1).filter(id=>!platform || id%2===(platform==='PC'?1:0)));
    }
  });
  it.each([1,2,6,7])('keeps absolute ranks and no duplicate rows on platform page %i',async page=>{
    const result=await loadProviderRanking('all-time',0,page,20,'PlayStation 5','2026-11-18');
    expect(result.count).toBe(125);expect(result.items.map(row=>row.rank)).toEqual(Array.from({length:Math.min(20,Math.max(0,125-(page-1)*20))},(_,i)=>((page-1)*20+i+1)*2));
  });
  it('admits mainstream mature tags and excludes adult-only, future, add-ons and local Early Access records',async()=>{
    state.snapshot.mockResolvedValue({results:[{...game(1),name:'Grand Theft Auto',tags:[{name:'Nudity'},{name:'Sexual Content'}]},
      {...game(2),name:'Hentai Clicker'}, {...game(3),released:'2099-01-01'}, {...game(4),name:'Game Soundtrack'},game(5)],fetchedAt:new Date().toISOString()});
    state.rows=[{rawg_id:5,slug:'early',release_status:'early_access',tags:[]}];
    expect((await loadProviderRanking('all-time',0,1,20,'','2026-11-18')).items.map(row=>row.rawgId)).toEqual([1]);
  });
  it('uses the provider platform list even when the historical local record only lists PC',async()=>{
    state.rows=[{rawg_id:2,slug:'canonical-console',title:'Game 2',platforms:['PC']}];
    expect((await loadProviderRanking('all-time',0,1,20,'PlayStation 5','2026-11-18')).items[0].slug).toBe('canonical-console');
  });
  it('does not hide a database failure behind provider-only results',async()=>{
    state.error={code:'57014'};await expect(loadProviderRanking('all-time',0,1,20,'','2026-11-18')).rejects.toMatchObject({code:'57014'});
  });
  it.each(['all-time','popular-in-year'] as const)('keeps low-volume %s positions without substituting local review evidence',async type=>{
    state.snapshot.mockResolvedValue({results:[{...game(1),ratings_count:2},{...game(2),ratings_count:5},{...game(3),rating:0,ratings_count:0}],fetchedAt:new Date().toISOString()});
    state.rows=[{rawg_id:2,slug:'tracked',review_count:5000}];
    const result=await loadProviderRanking(type,2025,1,20,'','2026-11-18');
    expect(result.items.map(row=>row.ratingsCount)).toEqual([2,5,0]);
    if(type==='all-time')expect(result.items.map(row=>row.rank)).toEqual([1,2,3]);
  });
  it('preserves RAWG rank and separates remakes without inheriting the original platform',async()=>{
    const remake={...game(1019942),name:'The Legend of Zelda: Ocarina of Time',slug:'the-legend-of-zelda-ocarina-of-time-2',
      released:'2026-11-05',rating:4.79,ratings_count:21,platforms:[{platform:{name:'Nintendo Switch'}}]};
    const original={...remake,id:7,slug:'the-legend-of-zelda-ocarina-of-time',released:'1998-11-21',platforms:[{platform:{name:'Nintendo 64'}}]};
    state.snapshot.mockResolvedValue({results:[remake,original,remake],fetchedAt:new Date().toISOString()});
    const list=(platform:string)=>loadProviderRanking('all-time',0,1,20,platform,'2026-12-23');
    expect((await list('')).items.map(row=>row.rawgId)).toEqual([1019942,7]);
    expect((await list('Nintendo Switch 2')).items[0]).toMatchObject({rank:1,platforms:['Nintendo Switch 2'],ratingsCount:21,metricSource:'rawg'});
    expect((await list('Nintendo Switch')).items).toEqual([]);
    expect((await list('Nintendo 64')).items[0]).toMatchObject({rank:2,rawgId:7});
  });
  it('keeps God of War 2018 on its canonical identity and selects its landscape art',async()=>{
    const background='https://media.rawg.io/media/games/4be/4be6a6ad0364751a96229c56bf69be59.jpg';
    state.snapshot.mockResolvedValue({results:[{...game(58175),name:'God of War (2018)',slug:'god-of-war-2',
      released:'2018-04-20',background_image:background}],fetchedAt:new Date().toISOString()});
    state.rows=[{id:'canonical-id',rawg_id:58175,steam_app_id:1593500,slug:'god-of-war-2018',release_status:'released',
      cover_image:background,header_image:'https://media.rawg.io/media/screenshots/e2e/e2e16b63691fab32fa20d99f3e6895a0.jpeg'}];
    expect((await loadProviderRanking('all-time',0,1,20,'','2026-11-18')).items[0]).toMatchObject({
      rawgId:58175,slug:'god-of-war-2018',catalogueId:'canonical-id',landscapeImage:background,landscapeImageKind:'artwork',
    });
  });
});
