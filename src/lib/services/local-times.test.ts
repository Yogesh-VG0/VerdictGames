import {it,expect} from 'vitest';
import raw from './local-times.json';
import {gameTimes} from './local-times';
it('exposes only complete identity matches with supported times',()=>{
  expect(Object.keys(raw)).toHaveLength(1056);
  for(const row of Object.values(raw)) {
    const entry=gameTimes(row);
    expect(entry?.count).toBeGreaterThanOrEqual(3);
    expect([entry?.main,entry?.extra,entry?.complete].some(t=>t && t>0)).toBeTruthy();
    expect(gameTimes({...row,slug:'other'})).toBeUndefined();
    expect(gameTimes({...row,id:'other'})).toBeUndefined();
    expect(gameTimes({...row,igdb_id:null})).toBeUndefined();
  }
});
