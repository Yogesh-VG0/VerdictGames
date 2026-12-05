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

/** @param {{id?: string, slug?: string, steam_app_id?: number | null, description?: string | null, developer?: string | null}} row */
export function reviewedGameMetadata(row) {
  const correction = row.id && Object.hasOwn(legacyDescriptions, row.id) ? legacyDescriptions[row.id] : undefined;
  if (!correction || row.slug !== correction.slug || row.steam_app_id !== correction.steam) return {};
  return {
    ...(typeof row.description === 'string' && row.description.startsWith(correction.startsWith) && { description: correction.description }),
    ...(row.id === valheimDeveloper.id && row.developer === valheimDeveloper.oldName && { developer: valheimDeveloper.name }),
  };
}
