import {it,expect} from 'vitest';
import { appendCalendarObservations } from './calendar-snapshot';
import { reviewedCalendarEntries, earlyAccessMilestone } from '../utils/reviewed-calendar';
import { getCalendarStatus, eventKind, isNotableRelease, eventSelection, calendarDestination } from '../utils/calendar-filters';
import {storeReleases} from '../utils/store-release-history.mjs';
import type {CalendarGame} from '../types';
import type {GameRow} from '../supabase/types';

const today='2026-12-26';
const month='2026-12';
const reviewed=reviewedCalendarEntries([],month,today);
it('exposes only the scoped store releases without carrying scores or inventing links',()=>{
  expect(reviewed).toHaveLength(7);
  expect(reviewed.every(row => !row.calendarHasDetailPage && row.score===0 && row.calendarUrl?.startsWith('https://'))).toBe(true);
  expect(reviewed.filter(row=>eventKind(row)==='port').map(row=>row.title)).toEqual(['Dome Keeper','Coral Island']);
  expect(reviewedCalendarEntries(reviewed,month,today)).toEqual(reviewed);
  expect(reviewedCalendarEntries([],'2027-01',today)).toHaveLength(0);
  expect(reviewedCalendarEntries([],month,'2026-12-01')).toHaveLength(0);
  const conflict = {...reviewed[0],releaseStatus:'delayed',calendarUrl:undefined};
  expect(reviewedCalendarEntries([conflict],month,today)[0]).toEqual(conflict);
});

it('preserves exact app and title checks and explicit artwork overrides',()=>{
  const eden = {...reviewed[0],title:'Edenwound',steamAppId:3890260,headerImage:'stored',calendarUrl:null};
  expect(reviewedCalendarEntries([eden],month,today)[0].headerImage).toContain('/3890260/');
  for(const change of [{isFeaturedManual:true},{title:'Different game'},{steamAppId:9},{calendarUrl:reviewed[0].calendarUrl}]){
    expect(reviewedCalendarEntries([{...eden,...change}],month,today)[0].headerImage).toBe('stored');
  }
});

it('separates verified Early Access from a later full release without carrying over reviews',()=>{
  const item = storeReleases.find(row=>row.slug==='path-of-exile-2')!;
  const row = {id:item.id, slug:item.slug, rawg_id:item.rawg, steam_app_id:item.app, release_date:item.full, release_status:'released'} as GameRow;
  const game = {...reviewed[0],slug:item.slug, steamAppId:item.app, reviewCount:52, score:90,verdictScore:90,communityScore:91};
  const event = earlyAccessMilestone(row,game,'2024-12',today)!;
  expect(event).toMatchObject({score:0,reviewCount:0,releaseStatus:'early-access',releaseDate:item.early});
  expect(event.verdictScore).toBeUndefined();
  expect(event.communityScore).toBeUndefined();
  for(const diff of [{id:'other'},{steam_app_id:1},{rawg_id:3},{release_status:'cancelled'}]){
    expect(earlyAccessMilestone({...row,...diff},game,'2024-12',today)).toBeUndefined();
  }
});

it('treats IGDB observations as external and unconfirmed once the date arrives',()=>{
  const rows:CalendarGame[]=[];
  const observation={igdb:123,steam:null,title:'Sample',slug:'sample',date:today,kind:'full' as const,
    platforms:['Nintendo Switch 2'],shot:null,cover:'co1',seen:Date.now()};
  appendCalendarObservations(rows,[observation, observation]);
  expect(rows[0]).toMatchObject({calendarHasDetailPage:false,score:0,calendarUrl:'https://www.igdb.com/games/sample'});
  expect(getCalendarStatus(rows[0],today).group).toBe('Unconfirmed');
  expect(getCalendarStatus(rows[0],'2026-12-25').group).toBe('Scheduled');
  appendCalendarObservations(rows,[observation, observation]);
  expect(rows).toHaveLength(1);
});

it('preserves selection across range and status navigation without accepting unknown filters',()=>{
  for(const kind of ['all','launch','remaster','port','early','other'] as const) {
    const selection={kind,notable:true};
    const path=calendarDestination(month,'PC',true,'week','Scheduled',false,selection);
    expect(eventSelection(new URL(path,'https://local.test').searchParams)).toEqual(selection);
  }
  expect(eventSelection(new URLSearchParams('event=constructor&show=bad'))).toEqual({kind:'all',notable:false});
  expect(isNotableRelease({...reviewed[0],calendarEntryPlatforms:['PC','macOS','Linux']})).toBe(false);
  expect(isNotableRelease({...reviewed[0],calendarEntryPlatforms:['PC','PlayStation 5']})).toBe(true);
  expect(isNotableRelease({...reviewed[0],calendarIsHot:true})).toBe(true);
});
