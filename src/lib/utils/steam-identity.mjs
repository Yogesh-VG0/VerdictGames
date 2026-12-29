// These historical catalogue rows remain addressable. Fence obsolete and
// shared Steam App IDs so they cannot supply the wrong game's evidence.
// https://tobyfox.itch.io/deltarune distributes the Chapters 1 and 2 demo.
// Steam 1671210 is the commercial game. Its demo is a separate app, 1690940.
// Withhold mixed evidence without assigning either listing to another record.
export const disputedSteamEdition = Object.freeze({
  id: 'eb9802ad-b53e-4a0b-8cff-c811ab200fe5', slug: 'deltarune-itch', rawg: 667350, app: 1671210,
});

/**
 * @param {string | undefined} slug
 * @param {number | null | undefined} app
 * @param {string} [id]
 */
export function hasDisputedSteamEdition(slug, app, id) {
  // Recently Added and Relevance use compact projections without a slug.
  // Match the historical row ID only in those projections.
  return app === disputedSteamEdition.app &&
    (slug === disputedSteamEdition.slug || (slug === undefined && id === disputedSteamEdition.id));
}

const sharedSteamListings = new Map([
  [disputedSteamEdition.slug,disputedSteamEdition.app],
  ['counter-strike-global-offensive', 730], ['muse', 2416450],
  ['fantasian', 2844850], ['final-fantasy-vii', 1462040],
  ['forza-motorsport-2005', 2440510], ['grid-2008', 703860],
  ['lost-judgment', 2058180], ['need-for-speed-most-wanted', 1262560],
  ['silent-hill-2-2001', 2124490],
  // QC Games' 2019 Early Access app is unrelated to the mixed legacy row.
  ['breach', 421650],
  // Lunistice by A Grumpy Fox is published on Steam as app 1701800.
  ['lunistice', 1327120],
  // The shipped DON'T NOD game is app 1966410. The same-named Evil Bunneh game is separate.
  ['aphelion', 1308630],
  // Ubisoft Singapore's game is app 2853730. The stored app does not resolve.
  ['skull-and-bones', 370010],
  // These Steam releases belong to different developers from the arcade and 8-bit originals.
  ['marble-madness', 2963370], ['ninja', 2488180],
  // Metro's Enhanced Edition has its own Steam library app (1449560).
  // The YoRHa offer on app 524220 does not have an edition-specific observation.
  ['metro-exodus-enhanced-edition', 412020], ['nierautomata-game-of-the-yorha-edition', 524220],
  // Steam lists the 2018 PC port, the Nonary Games collection and the HD
  // remaster respectively. These rows are distinct historical releases.
  ['chrono-trigger-hd', 613830],
  ['999-nine-hours-nine-persons-nine-doors', 477740],
  ['shin-megami-tensei-iii-nocturne', 1413480],
  // Shadowkeep has a separate DLC store listing (1090200). App 1085660 measures the base game.
  ['destiny-2-shadowkeep', 1085660],
  // These Steam listings identify a different release from the named legacy row.
  ['halo-combat-evolved', 1064221], ['marvels-spider-man', 1817070],
  ['ghost-of-tsushima', 2215430], ['control', 870780],
  // Steam identifies these AppIDs as the separate Director's Cut, Ultimate and GOTY releases.
  ['deus-ex-human-revolution', 238010], ['castlevania-lords-of-shadow', 234080], ['batman-arkham-city', 200260],
]);

export const legacySharedSteamKeys = [...sharedSteamListings].map(([slug, appId]) => `${slug}:${appId}`);

export function isLegacySharedSteamListing(slug, appId) {
  return sharedSteamListings.has(slug) && sharedSteamListings.get(slug) === appId;
}

const wrongSteamBlends = new Set([
  'chrono-trigger-hd', '999-nine-hours-nine-persons-nine-doors', 'shin-megami-tensei-iii-nocturne',
  'control', 'destiny-2-shadowkeep', 'ghost-of-tsushima', 'halo-combat-evolved', 'marvels-spider-man',
]);

export function hasLegacyWrongSteamBlend(row) {
  if (hasDisputedSteamEdition(row.slug, row.steam_app_id)) return true;
  return row.score_source === 'steam' && wrongSteamBlends.has(row.slug) &&
    isLegacySharedSteamListing(row.slug, row.steam_app_id);
}
