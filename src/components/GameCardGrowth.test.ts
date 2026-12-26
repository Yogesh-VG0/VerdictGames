import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import GameCard from './GameCard';
import {observationAge} from './CardActivity';
import type {GameCardData} from '@/lib/types';

const game = {
  id:'player-sample', slug:'player-sample', title:'Player sample', genres:[], platforms:['PC'],
  score:60, coverImage:'', verdictSummary:'', verdictLabel:'MIXED', releaseDate:'2017-12-21', currentPlayers:709648, momentum:0.0536,
  playersUpdatedAt:'2026-12-24T12:18:49.979Z', trendingReason:'Trending Up',
} satisfies GameCardData;

for (const variant of ['default','compact'] as const) {
  it('renders measured growth and time in '+variant+' cards without promoting popularity to growth',()=>{
    const render=(patch:Partial<GameCardData>)=>renderToStaticMarkup(createElement(GameCard,{game:{...game,...patch},variant}));
    const html=render({});
    expect(html).toContain('>≈+5.5% from ~672,600 players</span>');
    expect(html).toContain('Dec 24, 2026, 12:18 PM UTC');
    expect(html).toContain('aria-label="Steam activity for Player sample, Player growth, 709,648 players, +5.5%"');
    expect(html).toContain('709.6K');
    expect(html).toMatch(/<\/a>.*<button .*popovertarget=/i);
    expect(html).toContain('role="dialog" popover="auto"');
    expect(html).toContain('21–27 hours earlier');
    expect(html.split('role="dialog"')[0]).not.toMatch(/672,600|Dec 24|Trending Up/);
    expect(render({trendingReason:'Past Momentum'})).toContain('Historical observation.');
    expect(render({trendingReason:'Past Momentum'})).toContain('>Past</span>');
    expect(render({trendingReason:'Popular Now'})).not.toContain('from ~');
    expect(render({playersUpdatedAt:undefined})).not.toContain('from ~');
    expect(render({momentum:0})).not.toContain('from ~');
  });
}

it('never describes an expired or future count as a current observation',()=>{
  const time=Date.parse(game.playersUpdatedAt);
  expect(observationAge(time,0)).toBeNull();
  expect(observationAge(time,time-1)).toEqual({stale:true,ageLabel:'Time unverified'});
  expect(observationAge(time,time+7200000)).toEqual({stale:false,ageLabel:'Updated 2h ago'});
  expect(observationAge(time,time+86400000)?.stale).toBe(false);
  expect(observationAge(time,time+86400001)).toEqual({stale:true,ageLabel:'Updated 1d ago'});
});

it('offers a 1x cover for the fixed-width Home rails while retaining high-density artwork',()=>{
  const coverImage='https://images.igdb.com/igdb/image/upload/t_cover_big_2x/coaczd.jpg';
  const html=renderToStaticMarkup(createElement(GameCard,{game:{...game,coverImage},belowHero:true}));
  expect(html).toContain('t_cover_big/coaczd.webp 256w');
  expect(html).toContain('t_cover_big_2x/coaczd.webp 384w');
  expect(html).toContain('(min-width: 640px) 208px, 176px');
});
