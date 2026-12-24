import {expect,it} from 'vitest';
import {growthCaption} from './growth-caption';
import {existingEdition} from './provider-edition';
it('labels estimated previous observations without inventing the interval',()=>{
 const obs={trendingReason:'Trending Up',momentum:Math.log(132/101),currentPlayers:131};
 expect(growthCaption(obs)).toBe('≈+31% from ~100 players');
 expect(growthCaption({...obs,trendingReason:'Popular Now'})).toBeNull();
 expect(growthCaption({...obs,momentum:Infinity})).toBeNull();
});
it('never rebinds an existing game to a same-name search hit',()=>{
 const game={title:'Portal',rawg_id:1,igdb_id:2,release_date:'2007-10-10'};
 const hit={name:'Portal',released:'2007-10-10',id:1};
 expect(existingEdition(game,'rawg',hit)).toBe(true);
 expect(existingEdition(game,'rawg',{...hit,id:2})).toBe(false);
 expect(existingEdition(game,'rawg',{...hit,released:'2026-10-10'})).toBe(false);
 expect(existingEdition(game,'rawg',{...hit,name:'Portal Remastered'})).toBe(false);
});
