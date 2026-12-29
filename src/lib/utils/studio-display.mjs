import { slugify } from './slug-format.mjs';

// Display aliases for existing shared developer hubs only. Preserve source
// credits and exact company filters. Never strip marks from arbitrary names.
// https://www.arena.net/en/games
// https://5pb.jp/event/cm108/
// https://poppy.works/services/ and https://www.mobygames.com/game/96136/factotum-90/
const aliases = new Map([
  ['Hazelight', 'Hazelight Studios'],
  ['ArenaNet®', 'ArenaNet'],
  ['ArenaNet', 'ArenaNet'],
  ['POPPY WORKS.', 'Poppy Works'],
  ['Poppy Works', 'Poppy Works'],
  ['5pb', '5pb.'],
  ['5pb.', '5pb.'],
]);

/** @param {string} credit */
export function studioDisplayName(credit) {
  const name = credit.trim();
  return aliases.get(name) ?? name;
}

/** @param {string} slug */
export function canonicalStudioSlug(slug) {
  if (slug === 'hazelight-studios') return 'hazelight';
  if (slug === 'iron-gate-studio') return 'dvoid';
  return slug;
}

/** @param {string} slug */
export function listedStudioSlug(slug) {
  return /^[a-z0-9_-]{1,150}$/.test(slug) && /[a-z0-9]/.test(slug) &&
    !/^(unknown|n-a|na|tba|none|unknown-developer)$/.test(slug);
}

/** @param {string} name @param {string} query */
export function matchesStudioName(name, query) {
  if (name.normalize('NFC').toLowerCase().includes(query)) return true;
  for (const [alias, canonical] of aliases) {
    if (name === canonical && alias.toLowerCase().includes(query)) return true;
  }
  return false;
}

/** @param {string} name */
export function listedStudioName(name) {
  return name.length <= 120 && !/[\p{Cc}]/u.test(name) && listedStudioSlug(slugify(name));
}
