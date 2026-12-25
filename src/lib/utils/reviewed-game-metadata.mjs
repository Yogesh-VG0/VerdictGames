import { storeReleasePatch } from './store-release-history.mjs';
import { isLegacySharedSteamListing } from './steam-identity.mjs';
import { isReviewedIgdbMismatch, reviewedIgdbMetadata } from './reviewed-igdb-identity.mjs';

// Reviewed against the publisher and exact Steam edition. Apply only to the
// recorded legacy values so later editorial or source corrections take precedence.
const legacyDescriptions = {
  '267525e0-fe5c-44bf-91c4-c43e4f65ac51': {
    slug: 'palworld', steam: 1623730, startsWith: 'Palworld is an upcoming action-adventure, survival, and monster-taming game',
    description: 'In Palworld, you explore an open world and catch creatures called Pals. They can fight alongside you, tend crops and help build your base. You can play alone or with friends.',
    source: 'https://store.steampowered.com/app/1623730/Palworld/',
  },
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
export const aWayOutDeveloper = Object.freeze({
  id: 'da6747a1-9066-4368-bc54-12e7363b14a3', slug: 'hazelight',
  name: 'Hazelight Studios', catalogueName: 'Hazelight', app: 1222700,
});

// Steam 566050 is a strategy collection while IGDB 370810 is a visual novel.
// Steam 421650 is QC Games' Breach while IGDB 251831 is the 2023 title.
/** @param {number | null | undefined} steamAppId @param {number | null | undefined} igdbId @param {number | null} [rawgId] */
export function hasConflictingIgdbIdentity(steamAppId, igdbId, rawgId = null) {
  return steamAppId === 566050 && igdbId === 370810 || steamAppId === 421650 && igdbId === 251831 ||
    isReviewedIgdbMismatch(steamAppId, igdbId, rawgId);
}

const unrelatedZeusGallery = new Set(['sczfz5', 'sczfz7', 'sczfz9', 'sczfza', 'sczfzb', 'sczfzd']);
const zeusGallery = ['1cb10ca7b48813ec8efbf7c505f9e10184392688', '5f57540d8fc246232b45fe234bbf2df3f52b6aa0',
  '334c3d900f8923dde9de3883b68d7e24fd3bde45', '11bc6a980dcf08e095b01c7fd30e8dd04375ade4']
  .map(image => 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/566050/ss_' + image + '.1920x1080.jpg?t=1626116105');

// Steam's exact /app/<id>/ pages carried a removal notice on 2026-12-14.
// Quarantine conflicting Free claims only. Delisting does not establish a price.
export const reviewedDelistedOffers = [
  { id:'935c0395-78e6-4455-9878-da8033fb48d3', slug:'universe-sandbox', app:72200 },
  { id:'4542a124-7fe6-4643-b83a-7584cc76e7e1', slug:'sam-and-max-104-abe-lincoln-must-die', app:8230 },
  { id:'bfebaf42-0a7c-496a-9fa3-08b9b1f99c86', slug:'ballistic-overkill', app:296300 },
  { id:'f7ced1ff-869f-4a62-ba89-e89e36287c1d', slug:'warface-ice-breaker', app:291480 },
];

// Evidence is the exact base-game listing in the US Steam store. Mobile
// records were checked against Supercell's exact Google Play packages.
const reviewedPaidApps = new Map([
  ['lego-batman', [21000, 16543, '6041cb7c-7d46-44d2-ac1c-fa73122f05d8']],
  ['lego-batman-3-beyond-gotham', [313690, 3513, 'b7fd47c6-9a4c-4f6c-a406-60861ce03a5f']],
  ['poly-bridge', [367450, 14447, '6b6dba9a-5837-4d3f-befa-16863c9596e7']],
  ['rising-storm-2-vietnam', [418460, 9753, '9c2df042-4cc5-4a0e-af4c-7523046f054b']],
  ['snapshot', [204220, 19601, 'de37a457-5e50-42de-b88b-959627c06a5a']],
]);
const groundedId = '6c5af75f-ed1f-443e-9984-0627cad5849d';
export const reviewedPaidIds = [...reviewedPaidApps.values()].map(([, , id]) => id);
// These exact base-game storefronts still require a purchase. The stored
// entitlement can be true for an old temporary promotion.
const reviewedExpiredFreeOffers = new Map([
  ['ark-survival-evolved', [346110, '73008421-0154-4f24-93f4-20aa9b09662b']],
  ['arc-raiders', [1808500, '47532645-a196-4a69-b1ef-d252d0d59285']],
]);
export const reviewedExpiredFreeIds = [...reviewedExpiredFreeOffers.values()].map(([, id]) => id).concat(groundedId);
const reviewedFreeApps = new Map([
  ['clash-of-clans', [1448, 5589, '50627c5e-72b1-403f-86ec-a92f62cb3201']],
  ['clash-royale', [415, 15707, '770fddbf-d17a-40de-bec1-1ae7e68842f9']],
]);

// Native and currently playable platforms from the exact publisher listings.
// EA retired first-generation Switch support on August 4, 2026.
export const reviewedPlatformGames = [
  { id: 'f0ae279f-169c-4672-bed0-46f9ed222d88', slug: 'apex-legends', app: 1172470,
    previous: ['PlayStation 4', 'Nintendo Switch', 'macOS', 'PC', 'Xbox One'],
    platforms: ['PC', 'PlayStation 4', 'PlayStation 5', 'Xbox One', 'Xbox Series X|S', 'Nintendo Switch 2'] },
  { id: '77f8fd50-f942-4f17-96be-53c15282f4e4', slug: 'hades-ii', app: 1145350,
    previous: ['PC', 'Nintendo Switch'],
    platforms: ['PC', 'macOS', 'PlayStation 5', 'Xbox Series X|S', 'Nintendo Switch', 'Nintendo Switch 2'] },
  // Square Enix released Game of the YoRHa Edition on PS4 and Steam.
  // Switch and Xbox use different edition names and SKUs.
  { id: '0762ef80-12f5-4d10-b7ae-d5f4780d7f56', slug: 'nierautomata-game-of-the-yorha-edition', app: 524220,
    previous: ['PlayStation 4', 'Xbox Series X|S', 'Xbox One', 'Nintendo Switch', 'PC'],
    platforms: ['PlayStation 4', 'PC'] },
  // Saber announced Switch 2, PS5, Xbox Series and PC for October 8, 2026.
  // RAWG 1015542 reports only the Switch family. There is no first Switch SKU.
  // https://www.nintendolife.com/games/nintendo-switch-2/clive-barkers-hellraiser-revival
  { id: '77e1324e-881f-4707-9606-f3c540a8b0e8', slug: 'clive-barkers-hellraiser-revival', app: null,
    previous: ['PlayStation 5', 'Nintendo Switch', 'Xbox Series X|S', 'PC'],
    platforms: ['PC', 'PlayStation 5', 'Xbox Series X|S', 'Nintendo Switch 2'] },
];

// RAWG appends a year to separate same-name entries. The publisher and the
// exact Steam app name the 2026 release Mixtape. The slug stays addressable.
// https://store.steampowered.com/app/2582320/Mixtape/
export const reviewedTitles = [
  { id: '655d25a2-fcb9-4c1d-bbef-52eed279f41f', slug: 'mixtape-2025', app: 2582320, previous: 'Mixtape (2025)', title: 'Mixtape' },
];

// Current store publisher for a changed credit. Match the recorded value so
// that later source or editorial changes take precedence.
// https://store.steampowered.com/app/513710/SCUM/
export const reviewedPublishers = [
  { id: '84b47c7c-6ef0-4afd-8e52-30f73259f080', slug: 'scum', app: 513710, previous: 'Devolver Digital', publisher: 'Gamepires' },
];

// The first listing was unlisted. The other Steam URLs redirected away
// from the game on December 14. None establishes a permanent free offer.
const missingOffers = new Map([
  ['4211a9ca-92c8-4d03-b236-b5578ef9e927', ['half-life-2-lost-coast', 340]],
  ['c21c567b-c01a-4ca1-a632-16462f6da034', ['pro-evolution-soccer-2017', 456610]],
  ['ff757ca3-a853-4e9a-8056-5e8ea96cc21f', ['breach', 421650]],
  ['20001a4e-497e-42ca-b0c8-86db50f8c8ad', ['szone-online', 316390]],
]);

/**
 * @param {{id?: string, slug?: string, title?: string | null, steam_app_id?: number | null, steam_url?: string | null, rawg_id?: number | null, igdb_id?: number | null, release_date?: string | null, description?: string | null, screenshots?: string[] | null, header_image?: string | null, is_featured_manual?: boolean | null, developer?: string | null, publisher?: string | null, platforms?: string[] | null, monetization?: string | null, is_free?: boolean | null}} row
 * @returns {{title?: string, developer?: string, publisher?: string, description?: string, cover_image?: string, header_image?: string, is_free?: boolean, release_status?: string, monetization?: 'Paid'|'Free'|'Unknown', platforms?: string[], release_date?: string, steam_app_id?: null, steam_url?: string | null, reviewed_full_release_month?: string, reviewed_identity_release_date?: string, igdb_id?: null, igdb_url?: null, igdb_rating?: null, igdb_summary?: null, screenshots?: string[], critic_score?: number | null, critic_source_count?: number, confidence?: number, score?: number, verdict_score?: number}}
 */
export function reviewedGameMetadata(row) {
  const studio = reviewedStoreDevelopers.find(([id, slug, app, previous]) =>
    row.id === id && row.slug === slug && row.steam_app_id === app && row.developer === previous);
  const patch = { ...reviewedFields(row), ...storeReleasePatch(row) };
  if (studio) patch.developer = studio[4];
  const exact = entry => entry.id === row.id && entry.slug === row.slug && entry.app === row.steam_app_id;
  const renamed = reviewedTitles.find(entry => exact(entry) && entry.previous === row.title);
  if (renamed) patch.title = renamed.title;
  const published = reviewedPublishers.find(entry => exact(entry) && entry.previous === row.publisher);
  if (published) patch.publisher = published.publisher;
  // Storefront and IGDB 5574 distinguish the current PC credits from
  // Telltale's 2016 console publishing credit. Preserve legacy platforms.
  if (row.id === '0cc4b64d-b705-4e87-92e5-e8dd03ba8e9b' && row.slug === '7-days-to-die' &&
      row.steam_app_id === 251570 && (row.rawg_id == null || row.rawg_id === 2255) &&
      (row.igdb_id == null || row.igdb_id === 5574)) {
    if (row.publisher === 'Telltale Games') patch.publisher = 'The Fun Pimps Entertainment LLC';
    // https://store.playstation.com/en-us/concept/10008451/
    // https://www.xbox.com/en-US/games/store/7-days-to-die/9P6DWL7R6NTL
    if (Array.isArray(row.platforms)) {
      patch.platforms = [...new Set([...row.platforms, 'PlayStation 5', 'Xbox Series X|S'])];
    }
  }
  const offer = missingOffers.get(row.id);
  if (offer && offer[0] === row.slug && offer[1] === row.steam_app_id &&
      row.monetization === 'Free' && row.is_free === false) patch.monetization = 'Unknown';
  return patch;
}

// Verified on 2026-12-20 against the exact Steam app's English appdetails.
// Match the old developer too, so subsequent source edits take precedence.
/** @type {Array<[string, string, number, string, string]>} */
export const reviewedStoreDevelopers = [
  // https://store.steampowered.com/app/251570/7_Days_to_Die/
  ["0cc4b64d-b705-4e87-92e5-e8dd03ba8e9b", "7-days-to-die", 251570, "Telltale Games", "The Fun Pimps"],
  // Steam 2062430 and Devolver's October 15, 2025 launch announcement.
  ["2aa4e805-67c2-4328-9adc-1af78c2e337e", "ball-x-pit", 2062430, "Kenny Sun", "Kenny Sun and Friends"],
  ["06406996-7257-4a05-906d-396b4013231d", "yakuza-4-remastered", 1105500, "SEGA", "RGG Studio"],
  ["105bb390-2ca5-4c42-9bc4-2eaa4f9d5da3", "townscaper", 1291340, "Raw Fury", "Oskar Stålberg"],
  ["1dd9ef7e-3348-42f6-abcb-cacee60e2684", "going-medieval", 1029780, "Eipix Entertainment", "Foxy Voxel"],
  ["4ab94dde-c838-465f-b69d-bae5eb1efd65", "football-manager-touch-2018", 624120, "SEGA", "Sports Interactive"],
  ["6aa272b3-b377-42c5-b688-785fdd28db07", "shadow-tactics-blades-of-the-shogun", 418240, "Daedalic Entertainment", "Mimimi Games"],
  ["7664e192-1638-4824-8558-1b9374d93073", "downwell", 360740, "Devolver Digital", "Moppin"],
  ["9cf62fa1-c462-460f-b8f4-4ba4bb482528", "kingdom-new-lands", 496300, "Raw Fury", "Noio"],
  ["c0e2524e-712a-4455-bbfe-21fb58ef9423", "borderlands-3", 397540, "2K", "Gearbox Software"],
  ["cc6b1610-b935-4587-8d84-f3e26a58ab55", "rogue-trooper-redux", 529490, "Rebellion", "TickTock Games"],
  ["cd5349ce-cb87-48f7-95d3-9c394877735e", "arcas-path-vr", 842120, "Rebellion", "Dream Reality Interactive"],
  ["24136d6b-a927-4e8e-8e83-4b0edcf3c217", "farming-simulator-19", 787860, "Focus Home Interactive", "GIANTS Software"],
  ["2f50ce73-b911-4be8-89dd-024ea1fc22f0", "sparklite", 943140, "Playdigious", "Red Blue Games"],
  ["4e19f8dc-d1ad-4e04-a6f5-d1b542315a22", "infernium", 789950, "Undercoders", "Carlos Coronado"],
  ["6faaecd7-42ba-4cfb-a680-804a10e79d43", "evoland-2", 359310, "Plug In Digital", "Shiro Games"],
  ["f8e1fc4f-29f3-45dd-8036-2947f4e11f54", "mother-russia-bleeds", 361300, "Devolver Digital", "Le Cartel Studio"],
  // Steam storefront and stored single-owner edition checked 2026-12-22.
  ["0072d618-6610-491f-9a75-85ee9ee6c174", "the-coma-recut", 600090, "Digerati Distribution", "Dvora Studio Co., Ltd."],
  ["09f86b9e-2146-4556-a3ff-1a9af0a928fb", "contra-operation-galuga", 2235020, "WayForward Technologies", "WayForward"],
  ["3e00072a-771b-441a-9c0a-9da5eb895986", "the-incredible-adventures-of-van-helsing-ii", 272470, "", "NeocoreGames"],
  ["3e9edd8d-a5ed-421b-bbb7-24a047e2d3dd", "momodora-reverie-under-the-moonlight", 428550, "ACTIVE GAMING MEDIA", "Bombservice"],
  ["7f1e6ccc-37bf-4155-a3ca-29991266c8da", "sword-art-online-fatal-bullet", 626690, "BANDAI NAMCO Entertainment America", "Dimps Corporation"],
  ["849c948b-a85d-42c3-8ad3-0c46da3a3304", "tales-of-arise", 740130, "Bandai Namco Entertainment", "Bandai Namco Studios Inc."],
  ["8e937853-d3cb-40d7-a9a8-39c3950499d3", "silt", 1325890, "Spiral Circus", "Spiral Circus Games"],
  // Steam app checked 2026-12-26. The store credits Gamepires in both roles.
  ["84b47c7c-6ef0-4afd-8e52-30f73259f080", "scum", 513710, "Croteam", "Gamepires"],
  ["967e2499-952d-4445-aa38-63d39b1f1613", "overcooked", 448510, "Team17 Digital", "Ghost Town Games Ltd."],
];

function reviewedFields(row) {
  if (row.monetization === 'Free' && row.is_free === false && reviewedDelistedOffers.some(
    offer => offer.id === row.id && offer.slug === row.slug && offer.app === row.steam_app_id
  )) return { ...reviewedIgdbMetadata(row), monetization: 'Unknown' };
  const reviewedIgdb = reviewedIgdbMetadata(row);
  if (Object.keys(reviewedIgdb).length) return reviewedIgdb;
  // https://store.steampowered.com/app/1222700/A_Way_Out/?l=english
  if (row.id === aWayOutDeveloper.id && row.slug === 'a-way-out' && row.steam_app_id === aWayOutDeveloper.app &&
      row.developer === 'Electronic Arts') return { developer: aWayOutDeveloper.name };
  const platformEvidence = reviewedPlatformGames.find(game => row.id === game.id && row.slug === game.slug && row.steam_app_id === game.app);
  const sharedSteamListing = isLegacySharedSteamListing(row.slug, row.steam_app_id);
  if (platformEvidence && !sharedSteamListing) return { platforms: platformEvidence.platforms };
  const expiredOffer = reviewedExpiredFreeOffers.get(row.slug);
  if (expiredOffer && row.steam_app_id === expiredOffer[0] && row.id === expiredOffer[1] &&
    (row.monetization === 'Free' || row.monetization === 'Paid')) return { is_free: false, monetization: 'Paid' };
  const paid = reviewedPaidApps.get(row.slug);
  if (paid && row.steam_app_id === paid[0] && (row.rawg_id === undefined || row.rawg_id === paid[1]) && row.id === paid[2] && row.is_free === false &&
    (row.monetization === 'Free' || row.monetization === 'Paid')) return { is_free: false, monetization: 'Paid' };
  const free = reviewedFreeApps.get(row.slug);
  if (free && row.id === free[2] && (row.rawg_id === undefined || row.rawg_id === free[0]) &&
    (row.igdb_id === undefined || row.igdb_id === free[1]) && row.steam_app_id == null && row.monetization === 'Free') {
    return { is_free: true, monetization: 'Free' };
  }
  if (row.slug === 'nier-replicant-v122474487139' && row.rawg_id === 422859 && row.steam_app_id === 1113560 &&
    ['2021-04-23', '2021-04-23T00:00:00.000Z'].includes(row.release_date)) return { release_date: '2021-04-23' };
  if (row.id === 'ff757ca3-a853-4e9a-8056-5e8ea96cc21f' && row.slug === 'breach' &&
    row.steam_app_id === 421650 && row.igdb_id === 251831) {
    const contaminated = 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/zy6wmcbo8nmbgtd53dyr.jpg';
    const gallery = Array.isArray(row.screenshots) ? row.screenshots : [];
    return { steam_app_id: null, steam_url: null, igdb_id: null, igdb_url: null, igdb_rating: null,
      ...(!row.is_featured_manual && row.description?.startsWith('Challenge your friends or other players in the world in a dynamic duel') && {
        description: 'Several games share the name Breach. The edition represented by this catalogue entry is still being verified.',
      }),
      ...(!row.is_featured_manual && row.header_image === contaminated && { header_image: '' }),
      ...(!row.is_featured_manual && gallery.includes(contaminated) && { screenshots: gallery.filter(url => url !== contaminated) }),
    };
  }
  if (sharedSteamListing && row.slug !== 'counter-strike-global-offensive' && row.slug !== 'muse') {
    // The base game's storefront grants the Enhanced Edition and sells the YoRHa edition.
    // Keep verified store access while distinguishing it from the app used for evidence.
    const isVerifiedSharedOffer = row.slug === 'metro-exodus-enhanced-edition' || row.slug === 'nierautomata-game-of-the-yorha-edition';
    const offerUrl = `https://store.steampowered.com/app/${row.steam_app_id}`;
    const steamUrl = isVerifiedSharedOffer && (row.steam_url === offerUrl || row.steam_url?.startsWith(`${offerUrl}/`))
      ? row.steam_url : null;
    return { steam_app_id: null, steam_url: steamUrl, ...(platformEvidence && { platforms: platformEvidence.platforms }) };
  }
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
  if (row.id === groundedId && row.slug === 'grounded' &&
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

// Co-developers belong in hubs and sitemaps. They never override the primary
// credit or independently authorize a Steam review or score correction.
/** @type {typeof reviewedStoreDevelopers} */
const coDevelopers = [
  // https://store.steampowered.com/app/226740/ and https://mly2.radialgames.com/
  ["4e101686-0892-4775-97f1-5b1608bf5ab7", "monster-loves-you", 226740, "Radial Games", "Dejobaan Games"],
  // Konami confirms M2 developed the adaptation https://www.konami.com/games/us/en/topics/1254/
  ["7f1a292a-7c7f-4293-9727-5cabd8cd770a", "castlevania-anniversary-collection", 1018010, "Konami Digital Entertainment", "M2"],
];
export const reviewedHubMemberships = [...reviewedStoreDevelopers, ...coDevelopers];

/** @param {Parameters<typeof reviewedGameMetadata>[0]} row */
export function developerHubCredits(row) {
  const primary = reviewedGameMetadata(row).developer ?? row.developer;
  const names = primary ? [primary] : [];
  for (const [id, slug, app, legacy, name] of coDevelopers) {
    if (row.id === id && row.slug === slug && row.steam_app_id === app && row.developer === legacy) names.push(name);
  }
  return names;
}
