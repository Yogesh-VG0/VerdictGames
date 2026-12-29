import { disputedSteamEdition } from '../utils/steam-identity.mjs';
import { createHash } from 'node:crypto';
import { removedSteamOffers, reviewedDelistedOffers, reviewedPlatformGames, reviewedPublishers, reviewedStoreDevelopers, reviewedTitles } from '@/lib/utils/reviewed-game-metadata.mjs';
import { reviewedSpellings } from '@/lib/utils/catalogue-spelling.mjs';
import { storeReleases } from '@/lib/utils/store-release-history.mjs';

// Persistent caches outlive a deployment and store mapped cards. A reviewed
// correction changes their keys, so an idle entry cannot restore the old value.
export const evidenceRevision = createHash('sha256').update(JSON.stringify([
  removedSteamOffers,
  disputedSteamEdition, reviewedDelistedOffers, reviewedPlatformGames, reviewedPublishers, reviewedStoreDevelopers, reviewedTitles, reviewedSpellings, storeReleases,
])).digest('hex').slice(0, 12);
