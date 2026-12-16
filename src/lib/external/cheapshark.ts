/**
 * VERDICT.GAMES — CheapShark API Integration
 *
 * Free deals & price comparison API. No key required.
 * Docs: https://apidocs.cheapshark.com/
 *
 * Server-only — never import in client code.
 */

import { recordProviderUsage } from "@/lib/utils/providerUsage";

const CHEAPSHARK_BASE = "https://www.cheapshark.com/api/1.0";

/** Tracked fetch for CheapShark - non-blocking usage recording */
async function trackedFetch(endpoint: string, url: string, init?: RequestInit): Promise<Response> {
  const start = Date.now();
  try {
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', 'VerdictGames/1.0 (https://verdict.games; contact@verdict.games)');
    const res = await fetch(url, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(4000) });
    recordProviderUsage("cheapshark", endpoint, res.ok, Date.now() - start);
    return res;
  } catch (err) {
    recordProviderUsage("cheapshark", endpoint, false, Date.now() - start);
    throw err;
  }
}

/* ───────── Response Types ───────── */

export interface CheapSharkDeal {
  internalName: string;
  title: string;
  metacriticLink: string;
  dealID: string;
  storeID: string;
  gameID: string;
  salePrice: string;        // "14.99"
  normalPrice: string;      // "29.99"
  isOnSale: "0" | "1";
  savings: string;           // "50.000000" (percentage)
  metacriticScore: string;   // "92"
  steamRatingText: string;   // "Very Positive"
  steamRatingPercent: string; // "95"
  steamRatingCount: string;
  steamAppID: string | null;
  releaseDate: number;        // epoch timestamp
  lastChange: number;         // epoch timestamp
  dealRating: string;         // "9.5"
  thumb: string;              // thumbnail URL
}

export interface CheapSharkGameInfo {
  info: {
    title: string;
    steamAppID: string | null;
    thumb: string;
  };
  cheapestPriceEver: {
    price: string;        // "4.99"
    date: number;         // epoch timestamp
  };
  deals: {
    storeID: string;
    dealID: string;
    price: string;
    retailPrice: string;
    savings: string;
  }[];
}

export interface CheapSharkSearchResult {
  gameID: string;
  steamAppID: string | null;
  cheapest: string;          // cheapest price as string
  cheapestDealID: string;
  external: string;          // game title
  internalName: string;
  thumb: string;
}

/** Store name mapping for CheapShark store IDs */
const STORE_MAP: Record<string, string> = {
  "1": "Steam",
  "2": "GamersGate",
  "3": "GreenManGaming",
  "7": "GOG",
  "8": "Origin",
  "11": "Humble Store",
  "13": "Uplay",
  "15": "Fanatical",
  "21": "WinGameStore",
  "23": "GameBillet",
  "24": "Voidu",
  "25": "Epic Games Store",
  "27": "Gamesplanet",
  "28": "Gamesload",
  "29": "2Game",
  "30": "IndieGala",
  "31": "Blizzard Shop",
  "33": "DLGamer",
  "34": "Noctre",
  "35": "DreamGame",
};

/* ───────── API Functions ───────── */

/**
 * Search CheapShark for a game by title.
 * Returns matching games with their cheapest known price.
 */
export async function searchCheapShark(
  title: string,
  limit = 5
): Promise<CheapSharkSearchResult[]> {
  try {
    const params = new URLSearchParams({
      title,
      limit: String(limit),
      exact: "0",
    });

    const res = await trackedFetch("search", `${CHEAPSHARK_BASE}/games?${params}`, {
      next: { revalidate: 1800 },
    });

    if (!res.ok) return [];

    const data: CheapSharkSearchResult[] = await res.json();
    return data ?? [];
  } catch (err) {
    console.error(`[CheapShark] Search failed for "${title}":`, err);
    return [];
  }
}

/**
 * Get detailed game info from CheapShark, including all current deals
 * and the cheapest price ever recorded.
 */
export async function getCheapSharkGame(
  gameId: string
): Promise<CheapSharkGameInfo | null> {
  try {
    const res = await trackedFetch("game", `${CHEAPSHARK_BASE}/games?id=${gameId}`, {
      next: { revalidate: 1800 },
    });

    if (!res.ok) throw new Error('Price provider unavailable');

    const data: CheapSharkGameInfo = await res.json();
    return data;
  } catch {
    throw new Error('Price lookup unavailable');
  }
}

/**
 * Get current deals, optionally filtered by Steam App ID.
 * Returns top deals sorted by deal rating.
 */
export async function getCheapSharkDeals(options?: {
  steamAppId?: number;
  storeId?: string;
  pageNumber?: number;
  pageSize?: number;
  sortBy?: "Deal Rating" | "Title" | "Savings" | "Price" | "Metacritic" | "Reviews" | "Release" | "Store" | "Recent";
}): Promise<CheapSharkDeal[]> {
  try {
    const params = new URLSearchParams({
      pageNumber: String(options?.pageNumber ?? 0),
      pageSize: String(options?.pageSize ?? 20),
      sortBy: options?.sortBy ?? "Deal Rating",
    });

    if (options?.steamAppId) {
      params.set("steamAppID", String(options.steamAppId));
    }
    if (options?.storeId) {
      params.set("storeID", options.storeId);
    }

    const res = await trackedFetch("deals", `${CHEAPSHARK_BASE}/deals?${params}`, {
      next: { revalidate: 1800 },
    });

    if (!res.ok) throw new Error('Price provider unavailable');

    const data: CheapSharkDeal[] = await res.json();
    return data ?? [];
  } catch {
    throw new Error('Price lookup unavailable');
  }
}

/** Get the store name for a CheapShark store ID. */
export function getStoreName(storeId: string): string {
  return STORE_MAP[storeId] ?? `Store #${storeId}`;
}

/** Build a CheapShark deal redirect URL. */
export function cheapSharkDealUrl(dealId: string): string {
  return `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(decodeURIComponent(dealId))}`;
}
