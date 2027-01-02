import { describe, expect, it } from 'vitest';
import { matchTitles } from './search-match.mjs';
import { expandGameSearchAlias } from '@/lib/search';

const rows = ['marvels-spider-man-remastered', 'baldurs-gate-iii', 'baldurs-gate', 'dark-souls-iii', 'dark-souls-ii-scholar-of-the-first-sin',
  'half-life-2', 'half-life', 'pokmon-sword-and-shield', 'stardew-valley', 'final-fantasy-vii', 'final-fantasy-viii',
  'red-dead-redemption-2', 'red-dead-redemption', 'the-legend-of-zelda-breath-of-the-wild', 'starcraft-ii', 'skate-3', 'resident-evil-4', 'minecraft', 'elden-ring']
  .map((slug, i) => ({ id: String(i), slug }));
const find = (query: string) => matchTitles(rows, expandGameSearchAlias(query)).map(row => row.slug);

describe('forgiving title search', () => {
  it.each([['spiderman', 'marvels-spider-man-remastered'], ['spider man', 'marvels-spider-man-remastered'], ["baldur's gate 3", 'baldurs-gate-iii'],
    ['baldurs gate 3', 'baldurs-gate-iii'], ['dark souls 3', 'dark-souls-iii'], ['final fantasy 7', 'final-fantasy-vii'], ['ff7', 'final-fantasy-vii'],
    ['red dead 2', 'red-dead-redemption-2'], ['rdr2', 'red-dead-redemption-2'], ['zelda breath', 'the-legend-of-zelda-breath-of-the-wild'],
    ['botw', 'the-legend-of-zelda-breath-of-the-wild'], ['starcraft 2', 'starcraft-ii'], ['pokemon', 'pokmon-sword-and-shield'], ['Pokémon', 'pokmon-sword-and-shield'],
    ['stardw valley', 'stardew-valley'], ['mine craft', 'minecraft'], ['re4', 'resident-evil-4'], ['half life', 'half-life']])('%s finds %s first', (query, slug) => {
    expect(find(query)[0]).toBe(slug);
  });
  it('keeps numbered sequels apart', () => {
    expect(find('dark souls 3')).toEqual(['dark-souls-iii']);
    expect(find('final fantasy 7')).not.toContain('final-fantasy-viii');
    expect(find('half life')).toEqual(['half-life', 'half-life-2']);
  });
  it('returns nothing for noise', () => {
    for (const query of ['zzzzqq', '%', 'a', 'the of', '']) expect(find(query)).toEqual([]);
  });
  it('reads initials and numbers without a nickname list', () => {
    const titles = ['god-of-war', 'horizon-zero-dawn', 'persona-5-royal', 'call-of-duty-modern-warfare-2', 'final-fantasy-xiv',
      'final-fantasy-vii', 'tom-clancys-rainbow-six-siege', 'elden-ring', 'hollow-knight', 'ib', 'the-last-of-us-part-i', 'assassins-creed-valhalla', 'schedule-i']
      .map((slug, i) => ({ id: String(i), slug }));
    const first = (query: string) => matchTitles(titles, query)[0]?.slug;
    for (const [query, slug] of [['gow', 'god-of-war'], ['hzd', 'horizon-zero-dawn'], ['p5r', 'persona-5-royal'], ['mw2', 'call-of-duty-modern-warfare-2'],
      ['ffxiv', 'final-fantasy-xiv'], ['ff14', 'final-fantasy-xiv'], ['r6', 'tom-clancys-rainbow-six-siege'], ['elden rng', 'elden-ring'],
      ['hollow nite', 'hollow-knight'], ['ib', 'ib'], ['ac valhalla', 'assassins-creed-valhalla'], ['schedule 1', 'schedule-i'], ['schedule i', 'schedule-i']]) expect(first(query), query).toBe(slug);
    expect(first('zz')).toBeUndefined();
    expect(first('xq9')).toBeUndefined();
  });
});

it('cached title tokens never retain excluded rows or a replaced slug', () => {
  const game = {id:'1',slug:'test-visible'};
  expect(matchTitles([game],'test visible')).toEqual([game]);
  expect(matchTitles([], 'test visible')).toEqual([]);
  game.slug = 'entirely-different';
  expect(matchTitles([game],'test visible')).toEqual([]);
  expect(matchTitles([game],'entirely different')).toEqual([game]);
});
