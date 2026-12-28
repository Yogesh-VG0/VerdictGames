// Capture the original navigation once, never the generation of a later
// destination. Only the offline pilot marks its approved HTML responses.
export function pilotGeneration() {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const markers = navigation?.serverTiming?.filter(entry => entry.name === 'verdict-pilot');
  if (!markers?.length) return null;
  return markers.length === 1 && /^[a-f0-9]{64}$/.test(markers[0].description)
    ? markers[0].description : undefined;
}

// Navigation only. A packaged document has no compatible Compare Flight tree.
// Admission and withdrawal checks remain independent on the serving edge.
export function usesCatalogueDocuments() {
  return typeof pilotGeneration() === 'string';
}
