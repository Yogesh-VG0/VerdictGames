import {test} from 'node:test';
import assert from 'node:assert/strict';
import {combineEvents} from './calendar-events.mjs';
test('GX tag, showcase identity, 48 hour merge and hardware exclusion',()=>{
 const row={title:'Games Showcase',releaseDate:'2027-01-01',tagLabel:'EVENT'};
 const base={name:'GAMES: Showcase!',start:Date.parse('2027-01-03'),description:'Details'};
 const result=combineEvents([base],[row,{...row,releaseDate:'2027-01-07'},...['ROG expo','Upgrade What Matters','Game Awards giveaway','Demo Festival'].map(title=>({...row,title})),{...row,tagLabel:'Giveaway'}]);
 assert.equal(result.events.length,2);
 assert.equal(result.merged,1);
 assert.equal(result.events[0].description,'Details');
});
