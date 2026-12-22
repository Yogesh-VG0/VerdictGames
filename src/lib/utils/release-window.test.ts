import {it, expect} from 'vitest';
import {loadReleaseWindow,releaseWindow,releaseRange} from './release-window';
import type {CalendarGame} from '@/lib/types';

it('uses Monday through Sunday across a UTC year boundary',()=>{
  expect(releaseWindow('week',new Date('2027-01-03T23:59Z'))).toEqual({first:'2026-12-28',last:'2027-01-03',months:['2026-12','2027-01']});
  expect(releaseWindow('week',new Date('2027-01-04T00:00Z')).first).toBe('2027-01-04');
  expect(releaseRange(['week'])).toBeUndefined();
});
it('includes today and 29 previous days even across a short February',()=>{
  expect(releaseWindow('last30',new Date('2027-03-01'))).toEqual({first:'2027-01-31',last:'2027-03-01',months:['2027-01','2027-02','2027-03']});
});
it('shows incomplete coverage and retains exact launches only from their owning month',async()=>{
  const items=['2026-12-27','2026-12-28','2027-01-01'].map(releaseDate=>({releaseDate} as CalendarGame));
  const data=await loadReleaseWindow('week',new Date('2027-01-02'),async month=>{
    if(month==='2027-01')throw Error('offline');
    return {month,items,gxSource:'empty',gxCount:0,dbCount:3};
  });
  expect(data.items).toEqual([items[1]]);
  expect(data.unavailable).toBe(true);
});
