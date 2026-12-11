import { isLegacySharedSteamListing } from '../../../src/lib/utils/steam-identity.mjs';

// Checked the storefront's declared features on December 11, 2026.
// Each tuple binds the feature evidence to the exact catalogue edition.
const steamFeatures = new Map([
  ['da6747a1-9066-4368-bc54-12e7363b14a3', ['a-way-out', 1222700, ['co-op']]],
  ['b1488368-10a4-424c-b04b-02b045e9071e', ['counter-strike-2', 730, ['multiplayer']]],
  ['3e179bd9-1cba-4bdf-bf7a-1ea14e747a66', ['dota-2', 570, ['co-op']]],
  ['6d35e5c3-0f6f-481c-aceb-737e3e43b222', ['it-takes-two', 1426210, ['co-op']]],
  ['6eebbf38-6128-4613-b6d3-8918a565396c', ['split-fiction', 2001120, ['co-op', 'multiplayer']]],
  ['1c43ab96-9e09-494d-86d8-50376b90d906', ['valheim', 892970, ['co-op']]],
]);

export function reviewedSteamDiscoveryModes(game) {
  const proof = steamFeatures.get(game.id);
  if (proof && proof[0] === game.slug && proof[1] === game.steam_app_id &&
      !isLegacySharedSteamListing(game.slug, game.steam_app_id)) return proof[2];
  return [];
}
