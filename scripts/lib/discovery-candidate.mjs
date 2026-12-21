// RAWG discovery already selected a provider identity. A fuzzy title lookup
// could switch editions after eligibility screening and costs another call.
export function ingestDiscoveryCandidate(sql, game, ingest) {
  if (!Number.isSafeInteger(game?.id) || game.id <= 0 ||
      typeof game.name !== 'string' || !game.name.trim() ||
      typeof game.slug !== 'string' || !game.slug.trim()) {
    return {success:false, message:'Missing exact RAWG discovery identity'};
  }
  return ingest(sql, game.name, {expectedSlug:game.slug, expectedRawgId:game.id});
}
