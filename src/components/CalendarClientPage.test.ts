import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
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
