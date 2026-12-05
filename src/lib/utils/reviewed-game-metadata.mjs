// Reviewed against the publisher and exact Steam edition. Apply only to the
// recorded legacy values so later editorial or source corrections take precedence.
const legacyDescriptions = {
  '1c43ab96-9e09-494d-86d8-50376b90d906': {
    slug: 'valheim', steam: 892970, startsWith: 'Valheim is an upcoming survival and sandbox video game',
    description: 'Valheim is a survival and exploration game from Iron Gate Studio. Explore a procedurally generated Norse world, build settlements, and take on its bosses solo or with friends.',
    source: 'https://www.valheimgame.com/faq/',
  },
  '583dc82d-2f27-4f86-abe4-4bb0032b7b0f': {
    slug: 'resident-evil-4', steam: 2050650, startsWith: 'Resident Evil 4 is a 2005 survival horror game',
    description: 'In Capcom’s 2023 remake of Resident Evil 4, Leon S. Kennedy searches for the president’s missing daughter in a remote European village.',
    source: 'https://www.residentevil.com/re4/en-us/',
  },
};

export const valheimDeveloper = Object.freeze({
  id: '1c43ab96-9e09-494d-86d8-50376b90d906', slug: 'iron-gate-studio', legacySlug: 'dvoid',
  oldName: 'Dvoid', name: 'Iron Gate Studio',
});

// This IGDB ID belongs to the Switch visual novel, while Steam 566050 is
// Impressions Games' PC strategy collection. Keep this conflict out of
// subsequent enrichment as well as the public record.
export function hasConflictingIgdbIdentity(steamAppId, igdbId) {
  return steamAppId === 566050 && igdbId === 370810;
}

const unrelatedZeusGallery = new Set(['sczfz5', 'sczfz7', 'sczfz9', 'sczfza', 'sczfzb', 'sczfzd']);
const zeusGallery = ['1cb10ca7b48813ec8efbf7c505f9e10184392688', '5f57540d8fc246232b45fe234bbf2df3f52b6aa0',
  '334c3d900f8923dde9de3883b68d7e24fd3bde45', '11bc6a980dcf08e095b01c7fd30e8dd04375ade4']
  .map(image => 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/566050/ss_' + image + '.1920x1080.jpg?t=1626116105');

/**
 * @param {{id?: string, slug?: string, steam_app_id?: number | null, rawg_id?: number | null, igdb_id?: number | null, release_date?: string | null, description?: string | null, screenshots?: string[] | null, developer?: string | null, monetization?: string | null, is_free?: boolean | null}} row
 * @returns {{developer?: string, description?: string, is_free?: boolean, monetization?: 'Paid', reviewed_full_release_month?: string, igdb_id?: null, igdb_url?: null, igdb_rating?: null, screenshots?: string[]}}
 */
export function reviewedGameMetadata(row) {
  if (row.id === 'f0d0773a-dd03-4ea8-bdeb-a2ccf24b457f' && row.slug === 'zeus-poseidon' &&
    row.rawg_id === 15446 && hasConflictingIgdbIdentity(row.steam_app_id, row.igdb_id)) {
    const gallery = Array.isArray(row.screenshots) ? row.screenshots : [];
    const retained = gallery.filter(url => {
      const image = typeof url === 'string' && url.match(/^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_[a-z0-9_]+\/([a-z0-9]+)\.(?:jpg|png|webp)$/i);
      return !image || !unrelatedZeusGallery.has(image[1]);
    });
    return { igdb_id: null, igdb_url: null, igdb_rating: null,
      ...(row.description?.startsWith('Enter a divine garden where passion ignites with Greek gods') && {
        description: 'This strategy collection from Impressions Games includes Zeus: Master of Olympus and Poseidon: Master of Atlantis. Build cities in ancient Greece and Atlantis, trade with neighbors, and contend with gods and mythological creatures.',
      }),
      ...(retained.length !== gallery.length && { screenshots: retained.length ? retained : zeusGallery }),
    };
  }
  // This is the announced 1.0 window for the existing Early Access game.
  // Preserve the source date and don't invent a day for the full release.
  // https://norestforthewicked.com/news/no-rest-for-the-wicked-1-0-delay-announcement
  if (row.id === 'ae07a960-39e8-4053-b38a-7c3a7a5b452b' && row.slug === 'no-rest-for-the-wicked' &&
    row.rawg_id === 973539 && row.steam_app_id === 1371980 && (!row.release_date || row.release_date.slice(0, 7) <= '2027-03')) {
    return { reviewed_full_release_month: '2027-03' };
  }
  // The Steam app is a paid base game. GX/legacy promotional pricing can
  // still appear as a dated offer without becoming permanent monetization.
  // https://store.steampowered.com/app/962130/Grounded/
  if (row.id === '6c5af75f-ed1f-443e-9984-0627cad5849d' && row.slug === 'grounded' &&
    row.steam_app_id === 962130 && row.monetization === 'Free') {
    return { is_free: false, monetization: 'Paid' };
  }
  const correction = row.id && Object.hasOwn(legacyDescriptions, row.id) ? legacyDescriptions[row.id] : undefined;
  if (!correction || row.slug !== correction.slug || row.steam_app_id !== correction.steam) return {};
  return {
    ...(typeof row.description === 'string' && row.description.startsWith(correction.startsWith) && { description: correction.description }),
    ...(row.id === valheimDeveloper.id && row.developer === valheimDeveloper.oldName && { developer: valheimDeveloper.name }),
  };
}
