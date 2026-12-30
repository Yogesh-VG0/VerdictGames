import types from './chart-types.mjs';

const supplementary = new Set(['Bundle', 'DLC', 'Expansion', 'Episode', 'Season', 'Pack']);
export const isSupplementalType = type => supplementary.has(type);
const known = new Map(types.map(([slug, source, type]) => [slug, { source, type }]));

// This evidence only governs chart admission. It never changes catalogue
// visibility or blocks access to an expansion through its parent.
export function eligibleForChart(game, saved = new Map()) {
  const source = game.igdb_id ?? game.igdbId;
  const current = saved.get(game.id);
  if (current && (source == null || source === current.source)) return !isSupplementalType(current.type);
  const entry = known.get(game.slug);
  if (entry && (source == null || source === entry.source)) return !isSupplementalType(entry.type);
  return true;
}
