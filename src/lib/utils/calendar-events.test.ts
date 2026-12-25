import {it,expect} from 'vitest';
import type {CalendarGame} from '@/lib/types';
import {reconcileCalendarEvents} from './calendar-events';
const raw = (rawgId:number,title:string,slug:string,releaseDate='2026-12-03')=>({
  rawgId,title,slug,releaseDate,id:slug,score:0,calendarHasDetailPage:false,
  releaseTiming:{precision:'day',value:releaseDate}
} as CalendarGame);
const pc=raw(1021444,'Aeterna Lucis','aeterna-lucis');
it('keeps first release separate from the Switch 2 event and preserves external-only identity',()=>{
  const games=reconcileCalendarEvents([pc],'2026-12-23');
  expect(games.map(x=>[x.releaseDate,x.calendarEntryPlatforms])).toEqual([
    ['2026-12-03',['PC']],['2026-12-14',['Nintendo Switch 2']]]);
  expect(games.every(g=>g.releaseStatus==='released' && !g.calendarHasDetailPage && !!g.calendarUrl)).toBe(true);
  expect(reconcileCalendarEvents(games,'2026-12-23')).toEqual(games);
  expect(reconcileCalendarEvents([pc],'2026-12-12')).toHaveLength(1);
});
it('requires exact edition, date, identity and affirmative launch evidence',()=>{
  for(const change of [{rawgId:1},{title:'Other'},{slug:'wrong'},{releaseStatus:'early-access' as const},
      {releaseDate:'2026-12-04'},{calendarHasDetailPage:true},{score:80}]) {
    const input=[{...pc,...change}];
    expect(reconcileCalendarEvents(input,'2026-12-23')).toEqual(input);
  }
  const entries=[raw(1020678,'Thief: The Dark Project Remastered','thief-the-dark-project-remastered'),
    raw(1019798,'Silver Palace','silver-palace','2026-12-14')];
  expect(reconcileCalendarEvents(entries,'2026-12-01')).toEqual(entries);
  expect(reconcileCalendarEvents(entries,'2026-12-23').map(x=>x.calendarEntryTag)).toEqual(['Remaster','Full release']);
});

it('links independently verified PC milestones without creating identities or assuming release from a date',()=>{
  const first=raw(1021315,'Void Skirmisher','void-skirmisher','2026-12-02');
  const last=raw(1021324,'We Need More Nails','we-need-more-nails','2026-12-09');
  const result=reconcileCalendarEvents([first,last],'2026-12-23');
  expect(result.map(x=>x.calendarUrl)).toEqual([
    'https://store.steampowered.com/app/1600110/', 'https://store.steampowered.com/app/4247170/',
  ]);
  expect(result.every(x=>x.calendarHasDetailPage===false && x.score===0 && x.releaseStatus==='released')).toBe(true);
  for (const change of [{steamAppId:7},{releaseStatus:'delayed'},{calendarEntryTag:'Early Access launch'}]) {
    const conflicted=[{...first,...change}];
    expect(reconcileCalendarEvents(conflicted,'2026-12-23')).toEqual(conflicted);
  }
});
