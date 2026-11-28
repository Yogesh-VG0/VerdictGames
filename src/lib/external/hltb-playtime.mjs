/** @param {unknown} title */
function normalizedTitle(title) {
  return typeof title === "string" ? title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() : "";
}

/** @param {unknown} value */
function roundSecondsToHours(value) {
  const seconds = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const hours = Math.round(seconds / 360) / 10;
  return hours > 0 ? hours : null;
}

/** @param {string} title @param {unknown} games */
export function selectHltbPlaytime(title, games) {
  const name = normalizedTitle(title);
  if (!name || !Array.isArray(games)) return null;
  const exact = games.filter(game => game && normalizedTitle(game.game_name) === name);
  if (exact.length !== 1) return null;
  const result = {
    main: roundSecondsToHours(exact[0].comp_main),
    extras: roundSecondsToHours(exact[0].comp_plus),
    completionist: roundSecondsToHours(exact[0].comp_100),
  };
  return result.main || result.extras || result.completionist ? result : null;
}

/**
 * Omit missing estimates from an update so a provider failure cannot erase
 * stored playtime or move its last successful fetch timestamp.
 * @param {ReturnType<typeof selectHltbPlaytime>} playtime
 * @param {string} fetchedAt
 */
export function hltbPlaytimeFields(playtime, fetchedAt) {
  if (!playtime) return {};
  return {
    ...(playtime.main == null ? {} : { hltb_main: playtime.main }),
    ...(playtime.extras == null ? {} : { hltb_extras: playtime.extras }),
    ...(playtime.completionist == null ? {} : { hltb_completionist: playtime.completionist }),
    hltb_last_fetched: fetchedAt,
  };
}
