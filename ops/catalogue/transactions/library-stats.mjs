const chunkSize = 500;
const maximumRows = 10_000;

async function publicGenres(env, ids) {
  const totals = new Map();
  if (!ids.length || !env.readListCatalogue || !env.verifyListCatalogue) return {};
  try {
    const catalogue = await env.readListCatalogue(ids);
    if (!catalogue || !Number.isSafeInteger(catalogue.revision) || catalogue.revision < 0 || !(catalogue.entries instanceof Map)) return {};
    for (const id of ids) {
      const entry = catalogue.entries.get(id);
      if (entry === null) continue;
      if (entry?.row?.id !== id || !Array.isArray(entry.row.genres)) return {};
      for (const genre of entry.row.genres) {
        if (typeof genre !== "string") return {};
        totals.set(genre, (totals.get(genre) ?? 0) + 1);
      }
    }
    if (await env.verifyListCatalogue(catalogue.revision) !== true) return {};
    return Object.fromEntries(totals);
  } catch {
    return {};
  }
}

export async function readLibraryStats(db, owner, env, reply) {
  const counts = new Map([["wishlist", 0], ["playing", 0], ["completed", 0], ["dropped", 0], ["paused", 0]]);
  const ids = [];
  let totalHours = 0;
  let ratingSum = 0;
  let ratingCount = 0;
  let after;
  for (;;) {
    let query = db.from("user_games").select("game_id,status,personal_rating,hours_played").eq("user_id", owner)
      .order("game_id").limit(chunkSize);
    if (after) query = query.gt("game_id", after);
    const result = await query;
    if (result.error || !result.data || ids.length + result.data.length > maximumRows) {
      return reply("Library statistics are temporarily unavailable. Please retry.", 503);
    }
    for (const row of result.data) {
      ids.push(row.game_id);
      if (counts.has(row.status)) counts.set(row.status, counts.get(row.status) + 1);
      totalHours += Number(row.hours_played) || 0;
      if (row.personal_rating != null) {
        ratingCount++;
        ratingSum += row.personal_rating;
      }
    }
    if (result.data.length < chunkSize) break;
    after = result.data.at(-1).game_id;
  }
  return reply({ total: ids.length, ...Object.fromEntries(counts), totalHours,
    averageRating: ratingCount ? Math.round(ratingSum / ratingCount) : 0, genreBreakdown: await publicGenres(env, ids) });
}
