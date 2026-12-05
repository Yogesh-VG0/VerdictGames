import type { ReleaseTiming } from './release-timing';

// Preserve the previously reviewed publisher windows when provider precision is absent.
const reviewedWindows = new Map([[973539, '2027-03'], [1015421, '2027-02']]);
const announcedFullReleases = new Map([
  [391403, '2026-12-11'], // https://store.steampowered.com/news/app/2694490/view/698779962638862661
  [469645, '2027-01-19'], // Canonical Titan Quest II entry mapped to Steam app 1154030.
  [1008106, '2027-01-19'], // THQ Nordic, https://titanquest2.thqnordic.com/
]);
const steamFullReleases = new Map([[2694490, 391403], [1154030, 469645]]);

export function reviewedOriginalEarlyAccessDay(slug: string, steamAppId?: number | null, fullDay?: string | null) {
  // https://www.valheimgame.com/news/valheim-1-0-has-arrived-/
  if (slug === 'valheim' && steamAppId === 892970 && fullDay === '2026-09-09') return '2021-02-02';
}

export function getReviewedReleaseTiming(rawgId: number | null | undefined, date?: string | null, providerTiming?: ReleaseTiming, steamAppId?: number | null): ReleaseTiming | undefined {
  // Catalyst, separate from Legacy of Atlantis. Embracer's 2026-11-11
  // schedule supersedes the 2025 reveal window, at calendar-year precision.
  // https://embracer.com/wp-content/uploads/2026/11/Q2-FY-2627-Presentation.pdf#page=9
  if (rawgId === 1015411) return { precision: 'year', value: '2028' };
  const edition = (steamAppId && steamFullReleases.get(steamAppId)) || rawgId;
  const announced = edition ? announcedFullReleases.get(edition) : undefined;
  if (announced && (!date || date <= announced)) return { precision: 'day', value: announced };
  if (providerTiming) return providerTiming;
  const month = rawgId ? reviewedWindows.get(rawgId) : undefined;
  if (month && (!date || date.startsWith(month) || date < month)) return { precision: 'month', value: month };
}
