// These historical catalogue rows remain addressable. Fence obsolete and
// shared Steam App IDs so they cannot supply the wrong game's evidence.
const sharedSteamListings = new Map([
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
  // RAWG 667350 is the free itch.io demo. The app is the paid 2025 game.
  ['deltarune-itch', 1671210],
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
  'control', 'deltarune-itch', 'destiny-2-shadowkeep', 'ghost-of-tsushima', 'halo-combat-evolved', 'marvels-spider-man',
]);

export function hasLegacyWrongSteamBlend(row) {
  return row.score_source === 'steam' && wrongSteamBlends.has(row.slug) &&
    isLegacySharedSteamListing(row.slug, row.steam_app_id);
}
