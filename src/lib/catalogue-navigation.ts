// Capture the original navigation once, never the generation of a later
// destination. Only the offline pilot marks its approved HTML responses.
export function pilotGeneration() {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const markers = navigation?.serverTiming?.filter(entry => entry.name === 'verdict-pilot');
  // Missing Server-Timing must never downgrade a packaged document to a
  // regular history check. Assets can require stricter handling, never grant it.
  if (!markers?.length) {
    return document.querySelector('script[src^="/vg-catalogue/_next/static/"]') ? undefined : null;
  }
  return markers.length === 1 && /^[a-f0-9]{64}$/.test(markers[0].description)
    ? markers[0].description : undefined;
}

// Navigation only. A packaged document has no compatible Compare Flight tree.
// Admission and withdrawal checks remain independent on the serving edge.
export function usesCatalogueDocuments() {
  return pilotGeneration() !== null;
}

// The dynamic app and the catalogue have different Next.js module graphs.
// Never request a dynamic Flight response from a packaged client.
export function openDynamicPage(router: { push: (href: string) => void }, href: string) {
  if (!href.startsWith('/') || new URL(href, location.origin).origin !== location.origin) {
    throw new Error('Expected a local application path');
  }
  if (usesCatalogueDocuments()) location.assign(href);
  else router.push(href);
}

// Let the edge reselect the document using the browser's current cookies.
// A recovery session must reach the password form without an intervening refresh.
export function finishAuthNavigation(
  router: { push: (href: string) => void; refresh: () => void },
  action: 'password' | 'confirmed' | 'recovery' | 'logout',
) {
  if (action === 'recovery') return openDynamicPage(router, '/reset-password');
  if (usesCatalogueDocuments()) location.reload();
  else if (action === 'confirmed') router.refresh();
}
