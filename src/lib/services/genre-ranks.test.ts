import {expect,it} from 'vitest';
import {genreRanks} from './genre-ranks';

it('ranks classified, released games only, and keeps one representative per Steam app',()=>{
  const games=['Zulu','Apple','Moon','Future','Moon Demo','Unsafe','Tag','Zulu Classic'].map((title,i)=>({
    title,slug:title.toLowerCase().replaceAll(' ','-'),id:String(i),developer:'Studio',publisher:'Studio',
    steam_app_id:i===7?100:100+i,review_count:i<2?25:10,genres:i===6?[]:['Action'],tags:['Action'],
    explore_primary_safe:i!==5,release_date:i===3?'2027-01-03':'2026-09-10'
  }));
  expect(genreRanks(games,games,'2027-01-02').top.map(row=>row.offset)).toEqual([1,0,2]);
});
