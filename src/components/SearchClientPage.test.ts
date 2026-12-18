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
    const render = (filterYear: number) => {
      const page = createElement(SearchClientPage, {
        initialState: parseSearchPageState({}), initialGamesData: null, filterYear,
      });
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, page));
      return Array.from(html.matchAll(/<option value="(\d{4})">\1<\/option>/g), match => Number(match[1]));
    };
    vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
    const years = render(2026);
    expect(years).toEqual(Array.from({ length: 62 }, (_, i) => 2031 - i));
    vi.setSystemTime(new Date('2027-01-01T00:00:01Z'));
    expect(render(2026)).toEqual(years);
    expect(render(2027)[0]).toBe(2032);
  } finally {
    vi.useRealTimers();
  }
});
