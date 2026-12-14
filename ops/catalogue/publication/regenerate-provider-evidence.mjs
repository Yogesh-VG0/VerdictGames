import { prepareIgdbPlaytime, prepareIgdbRatings } from "../../igdb-evidence/collector.mjs";
import { rawgFetchJson } from "../../../scripts/lib/rawg-client.mjs";
import { isPublicRawgContentAllowed } from "../../../src/lib/utils/public-safety.mjs";
import { needsProviderPortrait, selectLandscapeArtwork } from "../../../src/lib/utils/artwork-policy.mjs";
import { readQualifiedSteamPortrait } from "../../../scripts/lib/steam-portrait-artwork.mjs";
import { isLegacySharedSteamListing } from "../../../src/lib/utils/steam-identity.mjs";
import { qualifiedRawgMetadata } from "./provider-metadata-fields.mjs";
import { fetchSteamReviews } from "../../../src/lib/external/steam-reviews-api.mjs";
import { parseSteamReviewSummary } from "../../../src/lib/external/steam-review-summary.mjs";
import { hasConflictingIgdbIdentity } from "../../../src/lib/utils/reviewed-game-metadata.mjs";

function exactTargets(cohort, key, limit) {
  const mapped = cohort.map(row => ({ ...row, [key]: Number(row[key]) }))
    .filter(row => Number.isSafeInteger(row[key]) && row[key] > 0);
  const counts = new Map();
  for (const row of mapped) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return mapped.filter(row => counts.get(row[key]) === 1).slice(0, limit);
}

export async function collectRegenerationEvidence(cohort, { env = process.env, rawg = rawgFetchJson,
  igdb = prepareIgdbPlaytime, igdbRatings = prepareIgdbRatings, steam = fetchSteamReviews, portrait = readQualifiedSteamPortrait,
  clock = Date.now, ratingCoverage = false, includeRawg = true, steamRotation = 0 } = {}) {
  // One small RAWG rotation and one batched IGDB read keep provider usage
  // independent of catalogue size. Preserve exact IDs and date precision.
  const rawgTargets = includeRawg ? exactTargets(cohort, "rawg_id", 4) : [];
  const igdbTargets = exactTargets(cohort.filter(row => !hasConflictingIgdbIdentity(Number(row.steam_app_id), Number(row.igdb_id), Number(row.rawg_id))),
    "igdb_id", ratingCoverage ? 161 : 6);
  if (ratingCoverage && igdbTargets.length > 160) throw new Error('The hourly IGDB shard exceeds its admitted provider batch');
  const igdbRead = ratingCoverage ? igdbRatings : igdb;
  const steamTargets = env.CATALOGUE_HOSTED_STEAM_AGGREGATES === 'true'
    ? exactTargets(cohort.filter(row => !isLegacySharedSteamListing(row.slug, Number(row.steam_app_id))), "steam_app_id", cohort.length) : [];
  const steamTarget = steamTargets.find(row => row.needs_summary === 1) ??
    steamTargets.find(row => row.needs_portrait === 1 &&
    needsProviderPortrait(row.cover_image, row.steam_app_id)) ??
    (steamTargets.length ? steamTargets[steamRotation % steamTargets.length] : null);
  const [rawgBatch, igdbBatch, steamBatch] = await Promise.allSettled([
    env.RAWG_API_KEY ? Promise.allSettled(rawgTargets.map(async row => {
      const item = await rawg(`/games/${row.rawg_id}`, { attempts: 1, timeoutMs: 5_000 });
      if (item.id !== row.rawg_id) throw new Error("RAWG did not return the requested identity");
      const exactPublicEdition = item.slug === row.slug && isPublicRawgContentAllowed(item);
      const headerImage = exactPublicEdition ? selectLandscapeArtwork({ rawg: item }) : "";
      let screenshots = [];
      if (exactPublicEdition && row.needs_screenshots) {
        try {
          const result = await rawg("/games/" + row.rawg_id + "/screenshots",
            { params: { page_size: 8 }, attempts: 1, timeoutMs: 5_000 });
          if (Array.isArray(result.results)) screenshots = result.results.slice(0, 16);
        } catch {
          // Other exact metadata remains eligible when the gallery is unavailable.
        }
      }
      return { id: row.id, rawgId: row.rawg_id, observedAt: new Date(clock()).toISOString(),
        released: item.released, tba: item.tba, rating: item.rating, ratingCount: item.ratings_count, metacritic: item.metacritic,
        ...(exactPublicEdition && { slug: row.slug }), ...(headerImage && { headerImage }),
        ...(row.needs_metadata && { metadata: qualifiedRawgMetadata(item, row, screenshots) }) };
    })) : [],
    env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && igdbTargets.length ? igdbRead({ games: igdbTargets,
      slugs: igdbTargets.map(row => row.slug), withMetadata: true,
      clientId: env.TWITCH_CLIENT_ID, clientSecret: env.TWITCH_CLIENT_SECRET }) : [],
    steamTarget ? (async () => {
      const appId = steamTarget.steam_app_id;
      const [aggregate, cover] = await Promise.allSettled([
        steam(appId, { languages: ['all'], limit: 1 }),
        !steamTarget.needs_summary && Object.hasOwn(steamTarget, 'cover_image') &&
          needsProviderPortrait(steamTarget.cover_image, appId) ? portrait(appId) : null,
      ]);
      const summary = aggregate.status === 'fulfilled' ? parseSteamReviewSummary(aggregate.value.query_summary) : null;
      const coverImage = cover.status === 'fulfilled' ? cover.value : null;
      return summary || coverImage ? [{ id: steamTarget.id, appId, observedAt: clock(),
        ...(summary && { summary }), ...(coverImage && { coverImage }) }] : [];
    })() : [],
  ]);
  const rawgEvidence = rawgBatch.status === "fulfilled" ? rawgBatch.value.filter(row => row.status === "fulfilled").map(row => row.value) : [];
  const igdbEvidence = igdbBatch.status === "fulfilled" ? igdbBatch.value.filter(row => row.igdb) : [];
  return { rawg: rawgEvidence, igdb: igdbEvidence, ...(steamTarget && { steam: steamBatch.status === "fulfilled" ? steamBatch.value : [] }),
    rawgCandidates: rawgTargets.length, igdbCandidates: igdbTargets.length };
}
