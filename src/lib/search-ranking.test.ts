import { expect, it } from 'vitest';
import { getSearchRobotsRule, getSearchSeoCopy, parseSearchPageState } from './search';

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
