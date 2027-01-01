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

it('keeps release headings, hides unconfirmed games and opens previews on site', () => {
  const items = ['Aurora', 'Breeze'].map<CalendarGame>((title, i) => ({
    id: title, title, slug: title.toLowerCase(), platforms: ['PC'], genres: [], tags: [],
    coverImage: '', headerImage: '', screenshots: [], developer: '', publisher: '', description: '',
    score: 0, verdictLabel: 'COMING SOON', verdictSummary: '', pros: [], cons: [], reviewCount: 0,
    monetization: 'Unknown', monetizationNotes: '', performanceNotes: '',
    calendarHasDetailPage: true, calendarCtaLabel: 'Steam', calendarUrl: 'https://store.steampowered.com/app/' + (i + 1),
    releaseDate: i === 0 ? '2026-12-25' : '', releaseStatus: 'upcoming',
  }));
  const html = renderToStaticMarkup(createElement(CalendarClientPage, {
    initialMonth: '2026-12', currentMonth: '2026-12', today: '2026-12-24', initialList: true,
    initialMonthData: { month: '2026-12', items, gxSource: 'empty', gxCount: 0, dbCount: 2 },
  }));
  expect(html.match(/<h[1-4]\b/g)).toEqual(['<h2','<h3','<h4']);
  expect(html).toContain('aria-controls="calendar-day-2026-12-25"');
  expect(html).not.toContain('calendar-day-TBA');
  expect(html).toContain('href="/game/aurora"');
  expect(html).not.toContain('href="https://store.steampowered.com');
  const unconfirmed=renderToStaticMarkup(createElement(CalendarClientPage,{
    initialMonth:'2026-12',currentMonth:'2026-12',today:'2026-12-24',initialView:'Unconfirmed',initialList:true,
    initialMonthData:{month:'2026-12',items:items.map(g=>({...g,calendarHasDetailPage:false})),gxSource:'empty',gxCount:2,dbCount:0}
  }));
  expect(unconfirmed).toContain('aria-controls="calendar-day-TBA"');
  expect(unconfirmed).toContain('Day to be announced');
  expect(unconfirmed).toContain('aria-haspopup="dialog"');
  expect(unconfirmed).not.toContain('href="https://store.steampowered.com');
});

it('shows dated posters first and marks the busy days', () => {
  const game = (title: string, releaseDate: string): CalendarGame => ({
    id: title, title, slug: title.toLowerCase(), platforms: ['PC'], genres: ['Action'], tags: [],
    coverImage: '', headerImage: '', screenshots: [], developer: '', publisher: '', description: '',
    score: 0, verdictLabel: 'COMING SOON', verdictSummary: '', pros: [], cons: [], reviewCount: 0,
    monetization: 'Unknown', monetizationNotes: '', performanceNotes: '',
    calendarHasDetailPage: true, releaseDate, releaseStatus: 'upcoming',
  });
  const html = renderToStaticMarkup(createElement(CalendarClientPage, {
    initialMonth: '2026-12', currentMonth: '2026-12', today: '2026-12-24',
    initialMonthData: { month: '2026-12', gxSource: 'empty', gxCount: 0, dbCount: 3,
      items: [game('Later', '2026-12-30'), game('Aurora', '2026-12-25'), game('Breeze', '2026-12-25')] },
  }));
  const strip = html.split('aria-label="Choose a day"')[1];
  expect(strip.match(/data-day="/g)).toHaveLength(31);
  expect(strip).toContain('aria-label="Friday, December 25, 2 releases"');
  expect(strip).toMatch(/data-day="2026-12-26"[^>]*disabled/);
  expect(strip.indexOf('/game/aurora')).toBeLessThan(strip.indexOf('/game/later'));
  // Three posters leave one, none, one or three places at two to six columns.
  expect(html).toContain('data-full="3"');
  expect(html).toContain('See January 2027');
});
