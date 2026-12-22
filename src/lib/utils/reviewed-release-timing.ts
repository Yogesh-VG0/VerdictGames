import { storeReleases } from './store-release-history.mjs';
import type { ReleaseTiming } from './release-timing';

// Preserve the previously reviewed publisher windows when provider precision is absent.
const reviewedWindows = new Map([[1015421, '2027-02']]);
const announcedFullReleases = new Map([
  [391403, '2026-12-11'], // https://store.steampowered.com/news/app/2694490/view/698779962638862661
  [469645, '2027-01-19'], // Canonical Titan Quest II entry mapped to Steam app 1154030.
  [1008106, '2027-01-19'], // THQ Nordic, https://titanquest2.thqnordic.com/
]);
const steamFullReleases = new Map([[2694490, 391403], [1154030, 469645]]);
const storefrontLaunches = new Map([
  [1021323, { steam: 5116070, date: '2026-12-09' }], // https://store.steampowered.com/app/5116070/
  [1021074, { steam: 3437190, date: '2026-12-08' }], // https://store.steampowered.com/app/3437190/
  [1020759, { steam: 1635500, date: '2026-12-08' }], // https://store.steampowered.com/app/1635500/
  [1020689, { steam: 2481240, date: '2026-12-09', earlyAccess: true }], // https://store.steampowered.com/app/2481240/
]);

export function getReviewedStoreLaunch(rawgId?: number | null, observedDate?: string | null, steamAppId?: number | null) {
  const launch = rawgId ? storefrontLaunches.get(rawgId) : undefined;
  if (launch && (!steamAppId || steamAppId === launch.steam) && (!observedDate || observedDate.slice(0, 10) <= launch.date)) return launch;
}

// Historical evidence only. A reviewed milestone does not authorize a source write.
const reviewedMilestones = [
  ...storeReleases,
  // https://www.valheimgame.com/news/valheim-1-0-has-arrived-/
  { id: '1c43ab96-9e09-494d-86d8-50376b90d906', slug: 'valheim', app: 892970,
    full: '2026-09-09', early: '2021-02-02' },
];

export function reviewedOriginalEarlyAccessDay(slug: string, steamAppId: number | null | undefined,
  fullDay: string | null | undefined, gameId: string) {
  const record = reviewedMilestones.find(item => item.id === gameId && item.slug === slug &&
    item.app === steamAppId && item.full && item.full === fullDay);
  return record?.early;
}

export function getReviewedReleaseTiming(rawgId: number | null | undefined, date?: string | null, providerTiming?: ReleaseTiming, steamAppId?: number | null): ReleaseTiming | undefined {
  // Catalyst, separate from Legacy of Atlantis. Embracer's 2026-11-11
  // schedule supersedes the 2025 reveal window, at calendar-year precision.
  // https://embracer.com/wp-content/uploads/2026/11/Q2-FY-2627-Presentation.pdf#page=9
  if (rawgId === 1015411) return { precision: 'year', value: '2028' };
  const storefront = getReviewedStoreLaunch(rawgId, date, steamAppId);
  if (storefront) return { precision: 'day', value: storefront.date };
  const edition = (steamAppId && steamFullReleases.get(steamAppId)) || rawgId;
  const announced = edition ? announcedFullReleases.get(edition) : undefined;
  if (announced && (!date || date <= announced)) return { precision: 'day', value: announced };
  // Moon Studios superseded the older October target and confirmed March
  // again in November. An undated or legacy provider estimate cannot hide it.
  // https://norestforthewicked.com/news/no-rest-for-the-wicked-1-0-delay-announcement
  if ((rawgId === 973539 || steamAppId === 1371980) && (!steamAppId || steamAppId === 1371980) &&
    (!rawgId || rawgId === 973539) && (!date || date.slice(0, 7) <= '2027-03')) {
    return { precision: 'month', value: '2027-03' };
  }
  if (providerTiming) return providerTiming;
  const month = rawgId ? reviewedWindows.get(rawgId) : undefined;
  if (month && (!date || date.startsWith(month) || date < month)) return { precision: 'month', value: month };
}
