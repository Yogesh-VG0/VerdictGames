import { expect, it } from 'vitest';
import { matchesChartFilters } from './utils/chart-filters.mjs';
import { buildSearchApiPath, searchGamesStateToFilters, getSearchRobotsRule, getSearchSeoCopy, matchesChartPage, parseSearchPageState } from './search';

it('round trips advanced chart links without weakening their predicates', () => {
  const scope = {sort:'most-reviewed', developer:'Caf\u00e9 & Co', publisher:'A+B', fromYear:'1999', toYear:'2010', minScore:'81'};
  const parsed = parseSearchPageState(scope).games;
  expect(parsed.discoveryError).toBeUndefined();
  const api = new URL(buildSearchApiPath(searchGamesStateToFilters(parsed)), 'https://verdict.games');
  expect(parseSearchPageState(api.searchParams).games).toMatchObject(scope);
  const card = {releaseDate:'2010-12-31', developer:'CAFE\u0301 & CO', publisher:'a+b', verdictScore:81};
  expect(matchesChartFilters(card, parsed)).toBe(true);
  for (const change of [{publisher:'A'}, {developer:'Cafe'}, {releaseDate:'1998-12-31'}, {verdictScore:80}])
    expect(matchesChartFilters({...card, ...change}, parsed)).toBe(false);
  for (const change of [{sort:'newest'}, {minScore:'101'}, {year:'2001'}, {fromYear:'2011'}, {publisher:' '}])
    expect(parseSearchPageState({...scope,...change}).games.discoveryError).toBeTruthy();
  api.searchParams.append('developer','Other');
  expect(parseSearchPageState(api.searchParams).games.discoveryError).toBeTruthy();
});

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

it('does not read a short title word inside a studio name as a match', async () => {
  const { rankCatalogueMatches } = await import('@/lib/services/catalogue-search-ranking');
  const row = (id: string, title: string, review_count: number) => ({ id, slug: id, title, review_count, steam_app_id: null, franchise: null,
    cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg', release_date: '2022-02-25', score: 90, verdict_score: 90, confidence: 1 });
  const rows = [row('a', 'Dark Souls: Artorias of the Abyss', 300), row('b', 'Elden Ring', 1_000_000)] as never[];
  expect(rankCatalogueMatches(rows, 'fromsoftware').map((game: { title: string }) => game.title)[0]).toBe('Elden Ring');
});
