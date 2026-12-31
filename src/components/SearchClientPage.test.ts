import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { parseSearchPageState } from '@/lib/search';

it('hydrates Search years from the prepared render even after epoch startup or a year boundary', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(0);
    const { default: SearchClientPage } = await import('./SearchClientPage');
    const render = (all: number[]) => {
      const page = createElement(SearchClientPage, {
        initialState: parseSearchPageState({}), initialGamesData: null, yearOptions:{all,released:all,upcoming:[]},
      });
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page));
      return Array.from(html.matchAll(/<option value="(\d{4})">\1<\/option>/g), match => Number(match[1]));
    };
    vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
    const years = render([2026, 2024, 1998]);
    expect(years).toEqual([2026, 2024, 1998]);
    vi.setSystemTime(new Date('2027-01-01T00:00:01Z'));
    expect(render([2026, 2024, 1998])).toEqual(years);
    expect(render([2027,2024])[0]).toBe(2027);
  } finally {
    vi.useRealTimers();
  }
});


it.each([
  ['top-rated', '', 'Verdict Picks'], ['highest-rated', '', 'Highest Rated'], ['hidden-gems', '', 'Hidden Gems'],
  ['most-reviewed', '', 'Most Reviewed'], ['trending', 'popular', 'Most Played'], ['trending', '', 'Trending Up'],
  ['upcoming', '', 'Upcoming by date'],
])('keeps Explore navigation and one active destination for %s %s', async (sort, activity, label) => {
  vi.stubEnv('NEXT_PUBLIC_VERDICT_CHARTS', '1');
  try {
    const { default: SearchClientPage } = await import('./SearchClientPage');
    const initialState = parseSearchPageState({ sort, platform: 'PC', genre: 'Action', ...(activity && { activity }) });
    const page = createElement(SearchClientPage, { explore: true, initialState, initialGamesData: null });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page));
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*?Explore collections.*?<\/button>/);
    expect(html).toContain('aria-label="Explore collections"');
    for (const group of ['Popular','Top Rated','Releases','Genres','More']) {
      expect(html).toMatch(new RegExp('<h3[^>]*><a[^>]*href="/explore[^"]*"[^>]*>' + group + '</a></h3>'));
    }
    expect(html).toContain('Popular Coming Soon');
    expect(html).not.toContain('Most Wishlisted');
    expect(html.indexOf('aria-label="Explore collections"')).toBeLessThan(html.indexOf('aria-label="Game filters"'));
    expect(html).toContain('aria-label="Game filters"');
    expect(html).not.toContain('aria-label="Browse collections"');
    expect(html).not.toContain('href="/search?sort=');
    expect(html).toContain('href="/explore?type=popular-in-year&amp;platform=PC"');
    expect(html).toContain('href="/explore?platform=PC&amp;genre=Action&amp;sort=trending&amp;activity=popular"');
    const selected = Array.from(html.matchAll(/<a [^>]*aria-current="page"[^>]*>(.*?)<\/a>/g),
      match => match[1].replace(/<[^>]*>/g, ''));
    expect(html.match(/aria-label="Explore collections"/g)).toHaveLength(1);
    expect(html).toContain('href="/explore?type=genre&amp;genre=action&amp;platform=PC"');
    expect(html).not.toContain('lg:overflow-y-auto');
    expect(selected).toEqual([label]);
  } finally {
    vi.unstubAllEnvs();
  }
});


it('renders crawlable previous and next links that preserve the platform and chart', async () => {
  const { default: Pagination } = await import('./ui/Pagination');
  const html = renderToStaticMarkup(createElement(Pagination, {
    currentPage: 162, totalPages: 325, onPageChange: () => {},
    pageHref: page => '/explore?sort=top-rated&platform=PC&page=' + page,
  }));
  expect(html).toContain('href="/explore?sort=top-rated&amp;platform=PC&amp;page=161" rel="prev"');
  expect(html).toContain('href="/explore?sort=top-rated&amp;platform=PC&amp;page=163" rel="next"');
  expect((html.match(/<a /g) ?? []).length).toBeLessThan(10);
});
