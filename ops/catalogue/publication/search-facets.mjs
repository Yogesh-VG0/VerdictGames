import { reviewedDelistedOffers, reviewedExpiredFreeIds, reviewedPaidIds, reviewedPlatformGames }
  from '../../../src/lib/utils/reviewed-game-metadata.mjs';
import { movedReleases } from '../../../src/lib/utils/store-release-history.mjs';
import { reviewedIgdbMetadata } from '../../../src/lib/utils/reviewed-igdb-identity.mjs';
import { SEARCH_GENRE_OPTIONS } from '../../../src/lib/utils/search-genres.mjs';

const families = new Map([
  ['PlayStation 5', ['PlayStation 5', 'PlayStation 4']],
  ['Xbox Series X|S', ['Xbox Series X|S', 'Xbox One']],
  ['Nintendo Switch', ['Nintendo Switch', 'Nintendo Switch 2']],
]);
const platforms = ['PC', ...families.keys(), 'PlayStation 4', 'Xbox One', 'Nintendo Switch 2', 'macOS', 'Linux'];

// Evaluate against the full authorized source, before narrowing to card columns.
// Mobile is verified separately by the live store listing query.
export function searchFacets(row) {
  const facets = [];
  for (const key of ['genres','tags','platforms']) {
    if (row[key] != null && (!Array.isArray(row[key]) || row[key].some(x=>typeof x!=='string')))
      throw Error('Invalid catalogue facets');
  }
  const genres = new Set([...(row.genres??[]), ...(row.tags??[])]);
  for (const genre of SEARCH_GENRE_OPTIONS) if (genres.has(genre)) facets.push('genre='+genre);
  const correction = reviewedPlatformGames.find(game=>game.id===row.id);
  for (const platform of platforms) {
    const options = families.get(platform) ?? [platform];
    const matches = list => options.some(name => list.includes(name));
    const changed = correction && matches(correction.previous)!==matches(correction.platforms);
    if (matches(changed ? correction.platforms : row.platforms??[])) facets.push('platform='+platform);
  }
  const moved = movedReleases.find(item=>item.id===row.id && item.slug===row.slug &&
    item.app===row.steam_app_id && item.rawg===row.rawg_id && item.previous===row.release_date &&
    (row.release_status==null || ['early_access','early-access','released'].includes(row.release_status)));
  const day = reviewedIgdbMetadata(row).reviewed_identity_release_date ?? moved?.full ?? row.release_date;
  if (day) facets.push('year='+day.slice(0,4));
  let price = row.monetization;
  if (price==='Free') {
    const delisted = row.is_free===false && reviewedDelistedOffers.some(x=>
      x.id===row.id && x.slug===row.slug && x.app===row.steam_app_id);
    const paid = reviewedExpiredFreeIds.includes(row.id) || (row.is_free===false && reviewedPaidIds.includes(row.id));
    if (delisted) facets.push('monetization=Unknown');
    price = paid ? 'Paid' : delisted ? null : 'Free';
  }
  if (['Free','Paid','Unknown'].includes(price)) facets.push('monetization='+price);
  return facets;
}
