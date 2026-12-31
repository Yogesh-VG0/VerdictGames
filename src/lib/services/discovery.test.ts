import {reviewSaved} from '../../../scripts/lib/saved-placements.mjs';
import {bonus} from './discovery-snapshots';
import {genrePlacement} from './explore';
import {it,expect} from 'vitest';
import {compact,link,showcases} from '../../../scripts/lib/discovery.mjs';
import {checkSurface} from '../../../scripts/lib/placement-rules.mjs';
it('requires the exact edition and emits only official stores',()=>{
  const row={igdb_id:17,title:'The Finals',steam_app_id:2073850};
  const g={name:'THE FINALS',id:17,external_games:[{external_game_source:1,uid:'2073850'}],
    websites:[{url:'https://store.steampowered.com/app/2073850/'},{url:'https://store.steampowered.com/app/9/'},{url:'javascript:void(0)'}],
    themes:[{name:'Action'}],dlcs:[{id:30,name:'Expansion'}],similar_games:[1,3]};
  expect(compact(row,g)).toMatchObject({stores:['https://store.steampowered.com/app/2073850/'],themes:['Action'],similar:[1,3],related:[{name:'Expansion',kind:'DLC'}]});
  expect(compact(row,{...g,name:'The Finals Remastered'})).toBeUndefined();
  expect(compact(row,{...g,external_games:[]})).toBeUndefined();
  expect(link('https://www.twitch.tv.invalid/watch',true)).toBeNull();
  expect(showcases([{id:7,name:'Show',start_time:1820000000,live_stream_url:'https://youtu.be/abc'}])[0].start).toBe(1820000000000);
});
it('reports missing, duplicate, mismatched, closed and incorrectly ranked entries',()=>{
  const row={slug:'fixture',release_date:'2027-05-01',release_status:'closed',genres:['RPG'],platforms:['Xbox']};
  const records=[{slug:'fixture',verdictScore:1},{slug:'fixture',verdictScore:5}];
  const alerts=checkSurface('deals',records,new Map([['fixture',row]]),'2026-12-30',{genre:'Adventure',platform:'PC',sort:'rating'});
  expect(alerts).toEqual(expect.arrayContaining(['1 closed','1 genre mismatch','2 duplicate','1 platform mismatch','2 order','1 not released']));
  expect(checkSurface('home',[],new Map(),'2026-12-30')).toEqual(['empty']);
});
it('keeps role-playing campaigns out of Adventure when the genre is secondary',()=>{
  expect(genrePlacement('adventure',['RPG','Adventure'],['CRPG'])).toBe(false);
  expect(genrePlacement('adventure',['Adventure','RPG','Strategy'],[])).toBe(false);
  expect(genrePlacement('adventure',['Adventure'],['Puzzle'])).toBe(true);
});
it('requires more than popularity before boosting a candidate',()=>{
  const target={themes:['Science fiction'],modes:['Multiplayer'],similar:[7],interest:0};
  const other={themes:[],modes:[],similar:[],interest:999};
  expect(bonus(target,other,6)).toBe(0);
  expect(bonus(target,other,7)).toBe(120);
  expect(bonus({...target,source_id:3},{...other,similar:[3]},6)).toBe(90);
  expect(bonus(target,target,6)).toBe(9);
});
it('distinguishes untested collections from verified empty and mismatched results',()=>{
  const result=reviewSaved({day:'2026-12-30',expected:['calendar','features','genre'],
    games:[{slug:'sample',title:'Sample',genres:['RPG','Adventure','Strategy'],igdb_id:1,id:'a',safe:true}],
    snapshots:[{id:'a',source:1,payload:{type:'Main Game',themes:['Fantasy']}}],
    surfaces:[{name:'features',status:200,filters:{themes:'Comedy'},items:[{slug:'sample'}]},
      {name:'genre',status:200,filters:{genre:'Adventure'},items:[{slug:'sample'}]}]});
  expect(result.missing).toEqual(['calendar']);
  expect(result.flagged).toBe(2);
});
