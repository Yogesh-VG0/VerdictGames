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
