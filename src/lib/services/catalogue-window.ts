const sixHours = 6 * 60 * 60 * 1000;

// The hosted admission slots start at 02:53, 08:53, 14:53 and 20:53 UTC.
// Leave room for provider verification and publication. Keep four sitemap
// scans a day and stagger them away from the larger Browse builds.
export function sitemapWindow(now: number) {
  return Math.floor((now - (3 * 60 + 10) * 60_000) / sixHours);
}

// Discovery includes day-dependent facets, so rotate at midnight UTC and
// every six hours thereafter. A saved read may use only the preceding key.
export function discoveryWindows(now: number) {
  const current = Math.floor(now / sixHours);
  const slot = (id: number) => ({
    day: new Date(id * sixHours).toISOString().slice(0,10),
    id,
  });
  return { current: slot(current), previous: slot(current - 1) };
}
