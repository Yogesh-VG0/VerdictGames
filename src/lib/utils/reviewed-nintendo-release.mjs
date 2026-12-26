// Reviewed base-game product. A provider preview may identify this game
// independently of the IGDB and Nintendo identities used for publication.
export const metroidRavenousRelease = Object.freeze({
  slug: 'metroid-ravenous',
  title: 'Metroid Ravenous',
  previewRawgId: 1019941,
  igdbId: 408719,
  releaseDate: '2027-01-28',
  platform: 'Nintendo Switch 2',
  url: 'https://www.nintendo.com/us/store/products/metroid-ravenous-switch-2/',
});

/** @param {{id: number, name: string, slug: string, released: string | null}} game */
export function matchReviewedNintendoPreview(game) {
  const release = metroidRavenousRelease;
  return game.id === release.previewRawgId && game.name === release.title && game.slug === release.slug &&
    game.released === release.releaseDate ? release : null;
}

// Nintendo's edition-specific listing supersedes a provider family label.
// The ID, slug, title and day must all agree. Never transfer this evidence to
// an earlier release with the same name or assume every Switch game runs on 2.
const reviewedEditions = [
  { ...metroidRavenousRelease, kind: 'base' },
  {
    previewRawgId: 1019942,
    slug: 'the-legend-of-zelda-ocarina-of-time-2',
    title: 'The Legend of Zelda: Ocarina of Time',
    releaseDate: '2026-11-05',
    platform: 'Nintendo Switch 2',
    kind: 'remake',
    url: 'https://www.nintendo.com/us/store/products/the-legend-of-zelda-ocarina-of-time-switch-2/',
  },
];

/** @param {{id:number,slug:string,name:string,released:string|null}} game */
export function reviewedNintendoEdition(game) {
  return reviewedEditions.find(row => row.previewRawgId === game.id && row.slug === game.slug &&
    row.title === game.name && row.releaseDate === game.released);
}

/**
 * @param {{id:number,slug:string,name:string,released:string|null}} game
 * @param {string[]} platforms
 */
export function editionPlatforms(game, platforms) {
  const edition = reviewedNintendoEdition(game);
  return edition ? [edition.platform] : platforms;
}

// RAWG reports the Switch family. A confirmed IGDB record names the console.
// Only call this after the IGDB identity matched. Omission never removes one.
/** @param {string[]} platforms @param {{platforms?: Array<{name?: string}> | null} | null | undefined} igdb */
export function switchEditions(platforms, igdb) {
  const names = Array.isArray(igdb?.platforms) ? igdb.platforms.map(item => item?.name) : [];
  if (!names.includes('Nintendo Switch 2')) return platforms;
  const kept = names.includes('Nintendo Switch') ? platforms : platforms.filter(name => name !== 'Nintendo Switch');
  return [...new Set([...kept, 'Nintendo Switch 2'])];
}
