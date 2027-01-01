import {it,expect} from 'vitest';
import {ratingEvidence,byEvidence,ancillary} from './ranking-evidence.mjs';
it('shrinks thin evidence without changing scores or double-counting overlapping totals',()=>{
 const low={id:'a',verdict_score:99,review_count:102};
 const high={id:'b',verdict_score:91,review_count:3500,igdb_rating_count:3000,igdb_critic_count:10};
 expect([low,high].sort(byEvidence)).toEqual([high,low]);
 expect(low.verdict_score).toBe(99);
 expect(ratingEvidence(high)).toBe(3750);
 expect(ratingEvidence({...high,steam_app_id:4,steam_total_count:140})).toBe(140);
 expect(ancillary({tags:['Utilities']})).toBe(true);
 expect(ancillary({version_parent:100})).toBe(true);
});

it('retains one title per edition group and the approved priors',async()=>{
 const {uniqueEditions,evidenceRank}=await import('./ranking-evidence.mjs');
 const base={title:'Bell',review_count:2000,verdict_score:95};
 expect(evidenceRank(base)).toBe(85);
 expect(evidenceRank({...base,steam_app_id:8,steam_total_count:20000})).toBe(85);
 expect(uniqueEditions([base,{...base,title:'Bell Remastered',review_count:10}])).toEqual([base]);
});
