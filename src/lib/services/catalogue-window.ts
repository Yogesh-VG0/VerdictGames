const sixHours = 6 * 60 * 60 * 1000;

// Only the 08:53 and 20:53 UTC feeds admit games. Wait out the full
// 30-minute slot plus seven minutes for publication. Keep four sitemap
// windows daily, staggered away from the larger Browse builds.
export function sitemapWindow(now: number) {
  return Math.floor((now - (3 * 60 + 30) * 60_000) / sixHours);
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
