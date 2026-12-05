// These historical catalogue rows remain addressable. A shared Steam App ID
// supplies current activity only to the storefront's current game.
export const legacySharedSteamSlugs = ['counter-strike-global-offensive', 'muse'];

export function isLegacySharedSteamListing(slug, appId) {
  return (slug === 'counter-strike-global-offensive' && appId === 730)
    || (slug === 'muse' && appId === 2416450);
}
