import { describe, expect, it } from 'vitest';
import { buildSearchApiPath, expandGameSearchAlias, parseSearchPageState } from '@/lib/search';
import { dedupePublicCanonicalRows, getPublicCanonicalPreference } from '@/lib/utils/publicCanonical';
import type { GameRow } from '@/lib/supabase/types';
import { GAME_DETAIL_SLUG_REDIRECTS } from './game-detail';

describe('catalogue identity aliases', () => {
  it.each([
    ['Hades  II', 'Hades II'],
    ['  NieR:\u00a0\u202fAutomata  ', 'NieR: Automata'],
    ['Cafe\u0301\tEnchante\u0301', 'Café Enchanté'],
    ['Sonic\u200bFrontiers', 'Sonic Frontiers'],
  ])('uses the same normalized text for page and API searches for %s', (query, expected) => {
    const state = parseSearchPageState(new URLSearchParams({ q: query, sort: 'top-rated', page: '2', platform: 'PC' }));
    expect(state.games).toMatchObject({ query: expected, sort: 'top-rated', page: 2, platform: 'PC' });
    const url = new URL(buildSearchApiPath({ query, sort: 'top-rated', page: 2, platform: 'PC' }), 'https://example.test');
    expect(url.searchParams.get('q')).toBe(expected);
  });

  it.each([['GTA', 'Grand Theft Auto'], ['gta 5', 'Grand Theft Auto V'], ['GTA IV', 'Grand Theft Auto IV'],
    ['PUBG','PlayerUnknown'], ['PUBG: Battlegrounds','PlayerUnknown'], ['cs:go','Global Offensive'],
    ['Helldivers II','HELLDIVERS 2'], ['Cities: Skylines 2','Cities: Skylines II'], ['Code Vein 2','Code Vein II'],
    ['Remnant II','Remnant 2'], ['Remnant II Ultimate','Remnant II Ultimate'],
    ['CS2', 'Counter Strike 2'], ['cs 2', 'Counter Strike 2'], ['gta-like', 'gta-like'],
    ['Nier Automata', 'NieR:Automata'], ['NieR:Automata', 'NieR:Automata'],
    ['NieR: Automata', 'NieR:Automata'],
    ['Nier Automata soundtrack', 'Nier Automata soundtrack'],
  ])('expands %s without changing unrelated search text', (query, expected) => {
    expect(expandGameSearchAlias(query)).toBe(expected);
  });
  it('uses the existing current Counter-Strike identity preference and Wukong canonical slug', () => {
    expect(getPublicCanonicalPreference(expandGameSearchAlias('cs2'))).toBe('counter-strike-current');
    expect(GAME_DETAIL_SLUG_REDIRECTS['black-myth-wu-kong']).toBe('black-myth-wukong');
  });
  it('returns Counter-Strike 2 when a historical GO row shares Steam app 730', () => {
    const current = { id: '2', title: 'Counter-Strike 2', steam_app_id: 730, score: 85, review_count: 100 } as GameRow;
    const legacy = { id: '1', title: 'Counter-Strike: Global Offensive', steam_app_id: 730, score: 98,
      current_players: 1000000, review_count: 9000000 } as GameRow;
    expect(dedupePublicCanonicalRows([legacy, current], { query: expandGameSearchAlias('CS2') })).toEqual([current]);
  });
});
