import {it,expect,vi} from 'vitest';
import raw from './local-times.json';
import {gameTimes} from './local-times';
import {appConflictReason} from '../../../scripts/lib/popular-intake.mjs';
import {playtimeBatch} from '../../../scripts/lib/playtime-observations.mjs';
import {ratingObservation} from '../../../scripts/lib/rating-observations.mjs';
it('checks allowance before spending and batches all selected IDs once',async()=>{
  const read=vi.fn(async()=>[{game_id:12,count:3,hastily:7200,normally:10800,completely:14400}]);
  expect((await playtimeBatch([12],read,()=>false)).size).toBe(0);
  const times=await playtimeBatch([12,12,13],read,()=>true);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith('game_time_to_beats',expect.stringContaining('(12,13)'));
  expect(ratingObservation({id:12},12,times)?.playtime).toEqual({count:3,main:2,extra:3,complete:4});
  expect(ratingObservation({id:12},13,times)).toBeUndefined();
});
it('prefers current verified time and never revives a superseded low sample',()=>{
  const row=Object.values(raw)[0];
  const record={source:row.igdb_id,playtime:{count:8,main:3,extra:4,complete:9}};
  expect(gameTimes(row,record)).toEqual(record.playtime);
  expect(gameTimes(row,{...record,source:1+row.igdb_id})).toEqual(gameTimes(row));
  expect(gameTimes(row,{...record,playtime:{...record.playtime,count:2}})).toBeUndefined();
});
it('holds same-app variants without admitting other same-app titles',()=>{
  for(const [name,other] of [['Remnant 2','Remnant II'],['Enshrouded (2024)','Enshrouded'],['Ash of Gods','Ash of Gods: Redemption']]){
    expect(appConflictReason(name,[other])).toBe('steam-title-variant-review');
  }
  expect(appConflictReason('GRID',['Other'])).toBe('duplicate-or-claimed');
  expect(appConflictReason('GRID',[])).toBeUndefined();
});
