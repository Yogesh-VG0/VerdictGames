import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import GameCard from './GameCard';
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
    expect(html).toMatch(/aria-label="Player sample, 709,648 Steam players, Trending Up, ≈\+5.5%/);
    expect(render({trendingReason:'Popular Now'})).not.toContain('from ~');
    expect(render({playersUpdatedAt:undefined})).not.toContain('from ~');
    expect(render({momentum:0})).not.toContain('from ~');
  });
}
