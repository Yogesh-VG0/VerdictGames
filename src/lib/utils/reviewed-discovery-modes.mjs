import { isLegacySharedSteamListing } from './steam-identity.mjs';

// Checked the storefront's declared features on December 11, 2026.
// Each tuple binds the feature evidence to the exact catalogue edition.
const steamFeatures = new Map([
  ['da6747a1-9066-4368-bc54-12e7363b14a3', ['a-way-out', 1222700, ['co-op']]],
  ['b1488368-10a4-424c-b04b-02b045e9071e', ['counter-strike-2', 730, ['multiplayer']]],
  ['3e179bd9-1cba-4bdf-bf7a-1ea14e747a66', ['dota-2', 570, ['co-op']]],
  ['6d35e5c3-0f6f-481c-aceb-737e3e43b222', ['it-takes-two', 1426210, ['co-op']]],
  ['6eebbf38-6128-4613-b6d3-8918a565396c', ['split-fiction', 2001120, ['co-op', 'multiplayer']]],
  ['1c43ab96-9e09-494d-86d8-50376b90d906', ['valheim', 892970, ['co-op']]],
  // Exact Steam appdetails features. Each of these responses declared both
  // Multi-player and Co-op as store features for the base game.
  ['005e5837-064c-494a-9077-fc78b81da423', ['left-4-dead-2', 550, ['co-op', 'multiplayer']]],
  ['b9b299fb-7ab2-4aab-a762-8e74ef3e6c75', ['portal-2', 620, ['co-op', 'multiplayer']]],
  ['8e4dacb4-04f6-4e3b-9b28-aee1053aaa51', ['deep-rock-galactic', 548430, ['co-op', 'multiplayer']]],
  ['6c5af75f-ed1f-443e-9984-0627cad5849d', ['grounded', 962130, ['co-op', 'multiplayer']]],
  ['3c3b1bf3-cb8b-49c2-a2e0-5f8d9aae73c2', ['terraria', 105600, ['co-op', 'multiplayer']]],
  ['a47c3af5-61d1-4416-af66-376c528f61e3', ['stardew-valley', 413150, ['co-op', 'multiplayer']]],
  ['70e63035-e562-4514-addd-1ba8c5a59ddf', ['monster-hunter-world', 582010, ['co-op', 'multiplayer']]],
  ['624cbec1-4ab9-4e4c-9e44-f7adb4929d41', ['warframe', 230410, ['co-op', 'multiplayer']]],
  ['5341b437-1c4c-4616-9550-2b5f0723d42b', ['risk-of-rain-2', 632360, ['co-op', 'multiplayer']]],
  ['f660a12c-e311-40de-8804-7de5c761649a', ['phasmophobia', 739630, ['co-op', 'multiplayer']]],
  ['cffac6ea-ad74-416a-b165-776b2e6694dd', ['lethal-company', 1966720, ['co-op', 'multiplayer']]],
  ['b472dc09-fbd5-48f9-a324-3ab25170ff5c', ['satisfactory', 526870, ['co-op', 'multiplayer']]],
  ['13c6fa43-a6f0-41bb-91f7-e49b7295ebd0', ['factorio', 427520, ['co-op', 'multiplayer']]],
  ['8f1e98ad-9ab6-457f-906c-cd87da86e72d', ['overcooked-2', 728880, ['co-op', 'multiplayer']]],
]);

export function reviewedSteamDiscoveryModes(game) {
  const proof = steamFeatures.get(game.id);
  if (proof && proof[0] === game.slug && proof[1] === game.steam_app_id &&
      !isLegacySharedSteamListing(game.slug, game.steam_app_id)) return proof[2];
  return [];
}

/** @param {{id: string, slug: string, steamAppId?: number}} game */
export function formatReviewedSteamModes({ id, slug, steamAppId }) {
  return reviewedSteamDiscoveryModes({ id, slug, steam_app_id: steamAppId })
    .map(mode => mode === 'co-op' ? 'Co-op' : 'Multiplayer').join(', ');
}
