import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { CalendarGame } from '@/lib/types';
import CalendarClientPage from './CalendarClientPage';
import { PLATFORM_FILTER_OPTIONS } from './ui/PlatformIcon';

function calendar() {
  return renderToStaticMarkup(createElement(CalendarClientPage, {
    initialMonth: '2026-12', currentMonth: '2026-12', today: '2026-12-24',
    initialPlatform: 'Nintendo Switch 2',
    initialMonthData: { month: '2026-12', items: [], gxSource: 'empty', gxCount: 0, dbCount: 0 },
  }));
}

it('names all month controls with their full year even when labels are abbreviated', () => {
  const html = calendar();
  const months = html.split('aria-label="Choose release month"')[1].split('aria-label="Next month"')[0];
  expect(months.match(/aria-label="[A-Za-z]+ 20\d\d"/g)).toHaveLength(12);
  expect(months).toMatch(/aria-label="December 2026"[^>]*aria-pressed="true"/);
  expect(months).toMatch(/aria-label="January 2027"[^>]*aria-pressed="false"/);
});

it('keeps all platform controls visible and distinguishes Switch 2 from the Switch family', () => {
  const group = calendar().split('aria-label="Filter calendar by platform"')[1].split('</div>')[0];
  expect(group).toContain('flex-wrap');
  expect(group).not.toContain('overflow-x-auto');
  const buttons = group.match(/<button .*?<\/button>/g) ?? [];
  expect(buttons).toHaveLength(PLATFORM_FILTER_OPTIONS.length);
  for (const [i, {value, label}] of PLATFORM_FILTER_OPTIONS.entries()) {
    expect(buttons[i]).toContain(`aria-pressed="${value === 'Nintendo Switch 2'}"`);
    expect(buttons[i]).toContain(label);
  }
});

it('exposes release days as headings above games and gives each store link its game name', () => {
  const items = ['Aurora', 'Breeze'].map<CalendarGame>((title, i) => ({
    id: title, title, slug: title.toLowerCase(), platforms: ['PC'], genres: [], tags: [],
    coverImage: '', headerImage: '', screenshots: [], developer: '', publisher: '', description: '',
    score: 0, verdictLabel: 'COMING SOON', verdictSummary: '', pros: [], cons: [], reviewCount: 0,
    monetization: 'Unknown', monetizationNotes: '', performanceNotes: '',
    calendarHasDetailPage: true, calendarCtaLabel: 'Steam', calendarUrl: 'https://store.steampowered.com/app/' + (i + 1),
    releaseDate: i === 0 ? '2026-12-25' : '', releaseStatus: 'upcoming',
  }));
  const html = renderToStaticMarkup(createElement(CalendarClientPage, {
    initialMonth: '2026-12', currentMonth: '2026-12', today: '2026-12-24',
    initialMonthData: { month: '2026-12', items, gxSource: 'empty', gxCount: 0, dbCount: 2 },
  }));
  expect(html.match(/<h[1-4]\b/g)).toEqual(['<h1', '<h2', '<h3', '<h4', '<h3', '<h4']);
  const days = html.match(/<h3\b.*?<\/h3>/g) ?? [];
  expect(days[0]).toContain('aria-controls="calendar-day-2026-12-25"');
  expect(days[1]).toContain('aria-controls="calendar-day-TBA"');
  expect(days[1]).toContain('Day to be announced');
  for (const game of items) expect(html).toContain('Steam<span class="sr-only"> for ' + game.title + ' (opens in a new tab)</span>');
});
