/**
 * VERDICT.GAMES — HowLongToBeat Client
 *
 * Fetches playtime estimates from HLTB's search API.
 * Returns main story, main+extras, and completionist times.
 */

import { selectHltbPlaytime } from "./hltb-playtime.mjs";

interface HLTBResult {
  main: number | null;
  extras: number | null;
  completionist: number | null;
}

/**
 * Search HowLongToBeat for a game and return playtime estimates in hours.
 * Uses their public search endpoint.
 */
export async function fetchHLTBData(gameTitle: string): Promise<HLTBResult | null> {
  try {
    const res = await fetch("https://howlongtobeat.com/api/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "verdict.games/1.0",
        "Referer": "https://howlongtobeat.com",
      },
      body: JSON.stringify({
        searchType: "games",
        searchTerms: gameTitle.split(" "),
        searchPage: 1,
        size: 5,
        searchOptions: {
          games: {
            userId: 0,
            platform: "",
            sortCategory: "popular",
            rangeCategory: "main",
            rangeTime: { min: null, max: null },
            gameplay: { perspective: "", flow: "", genre: "" },
            rangeYear: { min: "", max: "" },
            modifier: "",
          },
          users: { sortCategory: "postcount" },
          filter: "",
          sort: 0,
          randomizer: 0,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) return null;

    const json = await res.json();
    return selectHltbPlaytime(gameTitle, json?.data);
  } catch (err) {
    console.warn("[HLTB] Failed to fetch data for:", gameTitle, err);
    return null;
  }
}
