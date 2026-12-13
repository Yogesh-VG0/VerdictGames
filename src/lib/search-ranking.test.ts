import { expect, it } from 'vitest';
import { getSearchRobotsRule, getSearchSeoCopy, matchesChartPage, parseSearchPageState } from './search';

it('checks corrected years, score, volume and stable ties again after chart hydration', () => {
  const first = { id:'a', releaseDate:'2021-07-28', verdictScore:93, reviewCount:100 };
  const next = { ...first, id:'b', verdictScore:92, reviewCount:1000 };
  expect(matchesChartPage('highest-rated','2021',[first,next])).toBe(true);
  expect(matchesChartPage('highest-rated','2002',[first])).toBe(false);
  expect(matchesChartPage('most-reviewed','',[first,next])).toBe(false);
  expect(matchesChartPage('most-reviewed','',[next,first])).toBe(true);
  expect(matchesChartPage('hidden-gems','',[next])).toBe(false);
  expect(matchesChartPage('highest-rated','',[{...first,id:'z'},first])).toBe(false);
  expect(matchesChartPage('highest-rated','',[{...first,verdictScore:undefined}])).toBe(false);
});

it.each(['highest-rated','most-reviewed','hidden-gems'])('keeps %s scoped to indexed discovery', sort => {
  const parsed = parseSearchPageState({sort, platform:'PC', year:'2004', genre:'Action'});
  expect(parsed.games.sort).toBe(sort);
  expect(parsed.games.discoveryError).toBeUndefined();
  expect(getSearchRobotsRule(parsed)).toBe('noindex,follow');
  expect(parseSearchPageState({sort,q:'Hades'}).games.discoveryError).toBeTruthy();
  expect(parseSearchPageState({sort,platform:'Android'}).games.discoveryError).toBeTruthy();
  expect(parseSearchPageState({sort,page:'2'}).games.discoveryError).toBeTruthy();
});

it('describes the composite ranking and keeps review facets out of the index', () => {
  const top = parseSearchPageState({ sort: 'top-rated', page: '2' });
  const copy = getSearchSeoCopy(top);
  expect(copy.title).toContain('Page 2');
  expect(copy.description).toContain('player activity');
  expect(copy.description).toContain('release age');
  expect(copy.description).not.toMatch(/highest-rated/i);
  const filtered = parseSearchPageState({ sort: 'catalogue-rank', minReviews: '1000' });
  expect(getSearchRobotsRule(filtered)).toBe('noindex,follow');
});
