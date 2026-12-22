const MAX_CANDIDATES = 120;
const MAX_INGESTIONS = 12;

// Provider search also returns music bundles. Match an explicit bundle
// suffix only, so a base game about music can still qualify independently.
export function isSoundtrackBundle(game) {
  return [game?.slug, game?.title, game?.name].some(value =>
    typeof value === 'string' &&
    /(?:^|[-\s])game[-\s]*(?:and|&|\+)[-\s]*(?:ost|(?:original[-\s]+)?soundtrack)(?:[-\s]+bundle)?$/i.test(value.trim()));
}

export async function selectEssentialDiscoveryGames(sql, games, limit = MAX_INGESTIONS) {
  const byRawgId = new Map();
  for (const game of games) {
    if (Number.isSafeInteger(game.id) && game.id > 0 && !byRawgId.has(game.id) && !isSoundtrackBundle(game)) {
      byRawgId.set(game.id, game);
      if (byRawgId.size === MAX_CANDIDATES) break;
    }
  }
  if (byRawgId.size === 0) return [];

  const known = await sql`
    SELECT DISTINCT rawg_id FROM public.games
    WHERE rawg_id = ANY(${[...byRawgId.keys()]}::int[])
  `;
  for (const { rawg_id } of known) byRawgId.delete(rawg_id);
  return [...byRawgId.values()].slice(0, Math.min(limit, MAX_CANDIDATES));
}
