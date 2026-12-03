import { prepareIgdbPlaytime } from "../../igdb-evidence/collector.mjs";
import { rawgFetchJson } from "../../../scripts/lib/rawg-client.mjs";

function exactTargets(cohort, key, limit) {
  const mapped = cohort.map(row => ({ ...row, [key]: Number(row[key]) }))
    .filter(row => Number.isSafeInteger(row[key]) && row[key] > 0);
  const counts = new Map();
  for (const row of mapped) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return mapped.filter(row => counts.get(row[key]) === 1).slice(0, limit);
}

export async function collectRegenerationEvidence(cohort, { env = process.env, rawg = rawgFetchJson,
  igdb = prepareIgdbPlaytime, clock = Date.now } = {}) {
  // One small RAWG rotation and one batched IGDB read keep provider usage
  // independent of catalogue size. Preserve exact IDs and date precision.
  const rawgTargets = exactTargets(cohort, "rawg_id", 4);
  const igdbTargets = exactTargets(cohort, "igdb_id", 6);
  const [rawgBatch, igdbBatch] = await Promise.allSettled([
    env.RAWG_API_KEY ? Promise.allSettled(rawgTargets.map(async row => {
      const item = await rawg(`/games/${row.rawg_id}`, { attempts: 1, timeoutMs: 5_000 });
      if (item.id !== row.rawg_id) throw new Error("RAWG did not return the requested identity");
      return { id: row.id, rawgId: row.rawg_id, observedAt: new Date(clock()).toISOString(),
        released: item.released, tba: item.tba, rating: item.rating, ratingCount: item.ratings_count, metacritic: item.metacritic };
    })) : [],
    env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && igdbTargets.length ? igdb({ games: igdbTargets,
      slugs: igdbTargets.map(row => row.slug), withMetadata: true,
      clientId: env.TWITCH_CLIENT_ID, clientSecret: env.TWITCH_CLIENT_SECRET }) : [],
  ]);
  const rawgEvidence = rawgBatch.status === "fulfilled" ? rawgBatch.value.filter(row => row.status === "fulfilled").map(row => row.value) : [];
  const igdbEvidence = igdbBatch.status === "fulfilled" ? igdbBatch.value.filter(row => row.igdb) : [];
  return { rawg: rawgEvidence, igdb: igdbEvidence, rawgCandidates: rawgTargets.length, igdbCandidates: igdbTargets.length };
}
