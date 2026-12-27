// The existing before-write classifier checks description, title, tags and
// genres. A false value can also mean an edition, so it cannot be treated as
// an exclusion. Read those rows and any unclassified rows in full. Never
// combine evidence from a later description with a different game's metadata.
type ClassifiedRow = { id: string; explore_primary_safe?: boolean | null; description?: string | null };

export async function completeDiscoverySources<T extends ClassifiedRow>(
  games: T[], signal: AbortSignal, readFull: (ids: string[], signal: AbortSignal) => Promise<T[]>,
): Promise<Array<T & ClassifiedRow>> {
  const missing = games.filter(game => game.explore_primary_safe !== true);
  const complete = new Map<string,T>();
  // Keep the PostgREST URL below the proxy limit. Serial, two requests for
  // the 253 exceptions in the December catalogue. Each caller must still
  // enforce its own withdrawal checks on the completed rows.
  for (let i=0;i<missing.length;i+=128) {
    signal.throwIfAborted();
    const ids = missing.slice(i,i+128).map(row => row.id);
    const rows = await readFull(ids,signal);
    if (rows.length !== ids.length) throw new Error('Incomplete discovery classification');
    rows.forEach((row,j) => {
      if (row.id !== ids[j] || row.description !== null && typeof row.description !== 'string')
        throw new Error('Invalid discovery classification');
      complete.set(row.id,row);
    });
  }
  return games.map(game => complete.get(game.id) ?? game);
}
