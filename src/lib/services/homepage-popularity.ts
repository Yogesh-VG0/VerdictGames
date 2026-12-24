import type { GameRow } from "@/lib/supabase/types";
import type { Game } from "@/lib/types";
import { isPrimaryDiscoveryGame } from "@/lib/utils/discovery";
import { hasUsableCardImage } from "@/lib/utils/mediaReadiness";
import { dedupePublicCanonicalRows } from "@/lib/utils/publicCanonical";
import { isPublicSafeGame } from "@/lib/utils/publicSafety";
import { confidenceWeightedScore, isSurfaceReady } from "@/lib/utils/quality";
import { hasEarlyAccessSignal, hasKnownFullRelease, hasUnreleasedStatus } from "@/lib/utils/release-status";
import { getFreshPlayerSignals, getPlayerGrowthEvidence, getPlayerGrowthLabelExpiry, getPlayerGrowthRank, PLAYER_ACTIVITY_FRESH_MS } from "@/lib/utils/trending";
import { isLegacySharedSteamListing } from "@/lib/utils/steam-identity.mjs";

export const ESTABLISHED_STEAM_REVIEWS = 50_000;
export const PLAYER_POPULARITY_MINIMUM = 750;
export const PLAYER_MOMENTUM_LOOKBACK_MS = 7 * 86_400_000;

function qualifiesForCurrentPopularity(players: number) {
  return players >= PLAYER_POPULARITY_MINIMUM;
}

export function getHomepagePopularityForDisplay(games: Game[], now = Date.now()) {
  let expiresAt = Infinity;
  const items = games.filter(game => game.coverImage).slice(0, 20).flatMap(game => {
    const reason = game.trendingReason;
    if (reason !== "Popular Now" && reason !== "Trending Up" && reason !== "Past Momentum") return [game];
    const observedAt = game.playersUpdatedAt ?? null;
    const observation = {
      slug: game.slug, steam_app_id: game.steamAppId,
      players_updated_at: observedAt,
      current_players: game.currentPlayers ?? null, momentum: game.momentum ?? 0,
    };
    if (reason === "Popular Now") {
      if (!game.steamAppId || isLegacySharedSteamListing(game.slug, game.steamAppId) ||
          !qualifiesForCurrentPopularity(getFreshPlayerSignals(observation, now).players)) return [];
      expiresAt = Math.min(expiresAt, Date.parse(observedAt ?? "") + PLAYER_ACTIVITY_FRESH_MS + 1);
      return [game];
    }
    const evidence = getPlayerGrowthEvidence(observation, now);
    if (!evidence) return [];
    expiresAt = Math.min(expiresAt, getPlayerGrowthLabelExpiry(observedAt, evidence));
    return [{ ...game, trendingReason: evidence === "fresh" ? "Trending Up" as const : "Past Momentum" as const }];
  });
  return { items, expiresAt };
}

const reasons = ["Trending Up", "Popular Now", "Past Momentum", "Established Popularity", "Editor's Pick"] as const;
type Reason = typeof reasons[number];
type Evidence = { reason: Reason; evidence: number };
type Exclusion = "release" | "publicSafety" | "artwork" | "readiness" | "evidence" | "duplicate";

function classify(row: GameRow, now: number, today: string, stableOnly: boolean): Evidence[] | Exclusion {
  const release = row.release_date ?? "";
  const releaseTime = Date.parse(release);
  if (!Number.isFinite(releaseTime) || new Date(releaseTime).toISOString().slice(0, 10) !== release || release > today
    || row.is_provisional || row.verdict_label === "COMING SOON" || hasUnreleasedStatus(row)) return "release";
  if (!isPublicSafeGame(row) || !isPrimaryDiscoveryGame(row)) return "publicSafety";
  if (isLegacySharedSteamListing(row.slug, row.steam_app_id)) return "duplicate";
  if (!hasUsableCardImage(row)) return "artwork";
  if (!isSurfaceReady(row, "homepageRail")) return "readiness";

  const steamReviews = row.steam_app_id ? row.steam_total_count ?? 0 : 0;
  // Legacy records often lack explicit lifecycle. Verified Steam usage or
  // review volume can establish availability independently of the date.
  const growth = !stableOnly && row.steam_app_id ? getPlayerGrowthEvidence(row, now) : null;
  const players = !stableOnly && row.steam_app_id ? getFreshPlayerSignals(row, now).players : 0;
  if (!hasKnownFullRelease(row) && !hasEarlyAccessSignal(row) && steamReviews === 0 && !growth && players <= 0) return "release";
  const evidence: Evidence[] = [];
  if (growth === "fresh") evidence.push({ reason: "Trending Up", evidence: getPlayerGrowthRank(row) });
  if (qualifiesForCurrentPopularity(players)) evidence.push({ reason: "Popular Now", evidence: players });
  if (growth === "stale") evidence.push({ reason: "Past Momentum", evidence: getPlayerGrowthRank(row) });
  if (steamReviews >= ESTABLISHED_STEAM_REVIEWS && confidenceWeightedScore(row) >= 65) {
    evidence.push({ reason: "Established Popularity", evidence: steamReviews });
  }
  if (row.is_trending_manual) evidence.push({ reason: "Editor's Pick", evidence: confidenceWeightedScore(row) });
  return evidence.length ? evidence : "evidence";
}

// Alternate the two Browse leaders without mixing percentages and player counts
// into one invented score. Keep both ordered lists intact for dedicated charts.
export function homeActivityPreview(rows: GameRow[], limit: number, now: number) {
  const { picks } = selectPublicPopularity(rows, rows.length, now);
  const rising = picks.filter(item => item.reason === "Trending Up");
  const played = selectPublicPopularity(rows, limit, now, { activity: "Popular Now" }).picks;
  const selected = new Map<string, typeof picks[number]>();
  for (let i = 0; i < Math.max(rising.length, played.length) && selected.size < limit; i++) {
    for (const item of [played[i], rising[i]]) {
      if (item && !selected.has(item.row.id) && selected.size < limit) selected.set(item.row.id, item);
    }
  }
  // If one title qualifies for both, the first slot it earned determines its label.
  for (const item of picks) {
    if (selected.size >= limit) break;
    if (!selected.has(item.row.id)) selected.set(item.row.id, item);
  }
  return [...selected.values()];
}

export function selectPublicPopularity(rows: GameRow[], limit: number, now: number, { stableOnly = false, activity }: {
  stableOnly?: boolean;
  activity?: Reason;
} = {}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const exclusions: Record<Exclusion, number> = {
    release: 0, publicSafety: 0, artwork: 0, readiness: 0, evidence: 0, duplicate: 0,
  };
  const uniqueRows = new Map(rows.map(row => [row.id, row]));
  const eligible = new Map<string, Evidence[]>();
  for (const row of uniqueRows.values()) {
    const candidate = classify(row, now, today, stableOnly);
    if (typeof candidate === "string") exclusions[candidate]++;
    else eligible.set(row.id, candidate);
  }
  exclusions.duplicate += rows.length - uniqueRows.size;
  const canonical = dedupePublicCanonicalRows([...uniqueRows.values()].filter(row => eligible.has(row.id)), {
    query: "counter-strike 2",
    observedNow: now,
  });
  exclusions.duplicate += eligible.size - canonical.length;
  const picks = canonical.flatMap(row => {
    const evidence = eligible.get(row.id)!;
    // The homepage has one label per game. A dedicated Browse view chooses
    // its own evidence after resolving the same canonical game identity.
    const match = activity ? evidence.find(entry => entry.reason === activity) : evidence[0];
    return match ? [{ row, ...match }] : [];
  })
    .sort((left, right) => reasons.indexOf(left.reason) - reasons.indexOf(right.reason)
      || right.evidence - left.evidence || left.row.id.localeCompare(right.row.id))
    .slice(0, limit);
  return { picks, exclusions };
}
