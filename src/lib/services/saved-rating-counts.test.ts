import {expect, it, vi} from 'vitest';
import {matchingCounts, savedRatingCounts} from './saved-rating-counts';
import {ratingEvidence} from '../utils/ranking-evidence.mjs';
import {ratingObservation} from '../../../scripts/lib/rating-observations.mjs';

const query = vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/server',()=>({getServerSupabase:()=>({from:()=>{
  const chain={select:()=>chain,gt:()=>chain,lt:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:query};
  return chain;
}})}));
it('stores actual voter and critic counts, not a total including both',()=>{
  expect(ratingObservation({id:4,rating_count:0,aggregated_rating_count:2,total_rating_count:90},4))
    .toEqual({source:4,igdb_rating_count:0,igdb_critic_count:2});
  expect(ratingObservation({id:4,rating_count:1},5)).toBeUndefined();
  expect(ratingObservation({id:4,rating_count:-1},4)).toBeUndefined();
});
it('reads matched console counts without affecting Steam weighting',async()=>{
  query.mockResolvedValueOnce({data:[{key:'rating:a',payload:{source:2,igdb_rating_count:20,igdb_critic_count:4}}]});
  const map=await savedRatingCounts();
  const row={id:'a',igdb_id:2};
  const evidence=matchingCounts(map,row);
  expect(ratingEvidence({...row,...evidence})).toBe(120);
  expect(ratingEvidence({...row,...evidence,steam_app_id:9,steam_total_count:60})).toBe(60);
  expect(matchingCounts(map,{...row,igdb_id:3})).toEqual({});
});
it('discards incomplete counts and falls back to reviewed evidence',async()=>{
  query.mockResolvedValueOnce({data:Array.from({length:1000},(_,i)=>({key:'rating:'+String(i).padStart(4,'0'),payload:{source:2,igdb_rating_count:20}}))})
    .mockResolvedValueOnce({error:true});
  expect((await savedRatingCounts()).size).toBe(0);
});
