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
