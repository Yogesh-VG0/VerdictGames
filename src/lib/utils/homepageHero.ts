import type { GameRow } from "@/lib/supabase/types";
import { getEvidenceReviewCount, hasStrongCriticEvidence } from "@/lib/utils/quality";
import { hasBrowseTrendingSignal } from "@/lib/utils/trending";
import {isPublicSafeRawgGame} from './publicSafety';
import type {RawgListItem} from '@/lib/external/rawg';
import type {SpotlightGame} from '@/lib/ui/homepage-props';
import { hasKnownFullRelease, hasUnreleasedStatus } from './release-status';
import { isPremiumHeroArtwork, reviewedHeroArtwork } from './artwork-policy.mjs';

export function hasWideHeroArtwork(row: GameRow): boolean {
  return Boolean(reviewedHeroArtwork({ slug: row.slug, igdbId: row.igdb_id, rawgId: row.rawg_id, steamAppId: row.steam_app_id })
    || row.header_image !== row.cover_image && isPremiumHeroArtwork(row.header_image, row.steam_app_id));
}

export function getHeroReason(game: SpotlightGame) {
  if (game.releaseStatus === 'early-access') return 'Early Access';
  if (game.spotlightReason) return game.spotlightReason;
  if (game.isFeaturedManual) return "Editor's Pick";
  if (game.isProvisional || game.verdictLabel === 'COMING SOON') return 'Upcoming';
  if (game.verdictLabel === 'JUST RELEASED') return 'Recent Release';
  if (game.isFree === true) return 'Free to Play';
  if (game.score >= 90 && (game.confidence ?? 0) >= 0.3) return 'Top Rated';
  return 'Spotlight';
}

const HERO_ACTIVITY_WINDOW_MS = 72 * 60 * 60 * 1000;
const reviewedSummaries = new Map([
  ['clair-obscur-expedition-33', { appId: 1903340, text: 'Join Expedition 33 on a mission to stop the Paintress before she erases another generation.' }],
  ['baldurs-gate-iii', { appId: 1086940, text: 'Gather a party and find a way to remove the mind flayer parasites before they take over.' }],
  ['dredge', { appId: 1562430, text: 'Pilot a fishing boat between islands, upgrade your gear and face what lurks below the waves.' }],
  ['abiotic-factor', { appId: 427410, text: 'Survive a paranormal outbreak in an underground lab, alone or with up to five fellow scientists.' }],
  ['split-fiction', { appId: 2001120, text: 'Team up as Mio and Zoe, two writers trapped inside the worlds of their own stories.' }],
  ['kingdom-come-deliverance-ii', { appId: 1771300, text: 'Ride into battle as Henry of Skalitz and seek revenge in a kingdom torn apart by war.' }],
  ['vampire-survivors', { appId: 1794680, text: 'Dodge swarms of monsters and spend the gold you collect on upgrades for your next run.' }],
  ['satisfactory', { appId: 526870, text: 'Harvest resources on an alien planet and build a sprawling network of automated factories.' }],
  ['enshrouded', { appId: 1203620, text: 'Explore the fog-covered realm of Embervale, build a base, and battle the creatures of the Shroud alone or with friends.' }],
  ['valheim', { appId: 892970, text: 'Settle a procedurally generated Norse wilderness, sail between biomes, and take on its bosses solo or with friends.' }],
  ['counter-strike-2', { appId: 730, text: 'Competitive team shooters meet round-by-round tactics in Valve’s current Counter-Strike release.' }],
  ['grounded', { appId: 962130, text: 'Shrunk to the size of an ant, explore the backyard, build shelter, and survive giant insects alone or in co-op.' }],
  ['balatro', { appId: 2379780, text: 'Build a deck around poker hands, then combine Jokers and upgrades to change the rules of each run.' }],
  ['hades-ii', { appId: 1145350, text: 'As Melinoë, wield the magic of Olympus and fight through the Underworld to confront the Titan of Time.' }],
  ['hollow-knight-silksong', { appId: 1030300, text: 'Guide Hornet through the haunted kingdom of Pharloom, mastering swift combat and uncovering what lies at its summit.' }],
]);

export function hasRecentHeroActivity(row: Pick<GameRow, 'players_updated_at'>, now = Date.now()) {
  const age = now - Date.parse(row.players_updated_at ?? '');
  return age >= 0 && age <= HERO_ACTIVITY_WINDOW_MS;
}

export function getHeroSummary(game:SpotlightGame):string | undefined {
  if ("summary" in game) return game.summary ?? undefined;
  const reviewed = reviewedSummaries.get(game.slug);
  if (reviewed && reviewed.appId === game.steamAppId && !game.isProvisional) return reviewed.text;
  const description=game.description?.trim();
  const staleEarlyAccessLead = game.releaseStatus === 'early-access' && /\bis an upcoming\b/i.test(description?.slice(0, 120) ?? '');
  const staleLaunchCopy = game.releaseStatus === 'released' && /\b(upcoming|will (?:be released|launch|release)|scheduled to (?:be released|launch|release)|(?:full|1\.0) release (?:is (?:scheduled|planned|set)|will))\b/i.test(description ?? '');
  const summary = staleLaunchCopy ? description?.split(/(?<=[.!?])\s+/).find(sentence => sentence.length > 40
    && !/\b(upcoming|scheduled|planned|set to|will (?:be released|launch|release)|early access)\b/i.test(sentence)) : description;
  if(summary && summary.length>20 && !staleEarlyAccessLead && !/is an exceptional|is a solid|has moments of brilliance|struggles to deliver|^Verdict\s+\d+\/100/i.test(summary)) {
    const clipped = summary.slice(0, 180);
    return summary.length <= 180 ? summary : clipped.replace(/\s+\S*$/, '') + '…';
  }
  if (game.releaseStatus === 'early-access') return 'Available in Early Access. The full release is still ahead.';
  if(game.isProvisional || game.verdictLabel==='COMING SOON') {
    return 'Explore the announced platforms, trailers and release details.';
  }
  if(game.verdictLabel==='JUST RELEASED')return 'Just released. A Verdict will appear when enough review data is available.';
}

export function eligibleHeroDiscoveryItems(items:RawgListItem[],day:string) {
  const midnight=Date.parse(`${day}T00:00:00Z`);const seen=new Set<number>();
  return items.filter(item=>{
    const release=Date.parse(`${item.released}T00:00:00Z`);
    if(!isPublicSafeRawgGame(item) || item.added<100 || !item.background_image
      || item.tba || item.released?.endsWith('-12-31')
      || !Number.isFinite(release) || release<midnight-14*86400000 || release>midnight+90*86400000 || seen.has(item.id))return false;
    seen.add(item.id);return true;
  });
}

export function selectHeroDiscoveryCandidates(items:RawgListItem[],day:string) {
  const ranked = eligibleHeroDiscoveryItems(items,day).sort((a,b)=>b.added-a.added || a.slug.localeCompare(b.slug));
  return [
    ...ranked.filter(item => item.released! <= day).slice(0, 2),
    ...ranked.filter(item => item.released! > day).slice(0, 2),
  ];
}

function getHomepageHeroAgeDays(row: Pick<GameRow, "release_date">): number {
  if (!row.release_date) return Number.POSITIVE_INFINITY;
  return (Date.now() - new Date(`${row.release_date}T00:00:00`).getTime()) / 86400000;
}

function isHomepageHeroManualCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const activityIsRecent = hasRecentHeroActivity(row);
  const currentPlayers = activityIsRecent ? row.current_players ?? 0 : 0;
  const momentum = activityIsRecent ? row.momentum ?? 0 : 0;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageHeroAgeDays(row);

  if (!row.release_date || verdictScore < 80) {
    return false;
  }

  if (currentPlayers < 2000 && !(ageDays <= 120 && verdictScore >= 85 && hasStrongCriticEvidence(row) && evidenceReviewCount >= 1000)) {
    return false;
  }

  if (ageDays <= 120) {
    return hasStrongCriticEvidence(row)
      || evidenceReviewCount >= 10000
      || momentum >= 0.04;
  }

  if (ageDays <= 240) {
    return (hasStrongCriticEvidence(row) && verdictScore >= 84)
      || evidenceReviewCount >= 25000
      || currentPlayers >= 4000
      || momentum >= 0.03;
  }

  return (hasStrongCriticEvidence(row) && verdictScore >= 86 && currentPlayers >= 3000)
    || evidenceReviewCount >= 75000
    || currentPlayers >= 8000
    || (currentPlayers >= 5000 && momentum >= 0.03);
}

export function isHomepageHeroAutoCandidate(row: GameRow): boolean {
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const activityIsRecent = hasRecentHeroActivity(row);
  const currentPlayers = activityIsRecent ? row.current_players ?? 0 : 0;
  const momentum = activityIsRecent ? row.momentum ?? 0 : 0;
  const verdictScore = row.verdict_score ?? row.score ?? 0;
  const ageDays = getHomepageHeroAgeDays(row);

  if (!row.header_image || row.header_image === row.cover_image || !row.release_date || ageDays < 0
    || hasUnreleasedStatus(row) || (row.is_provisional && !hasKnownFullRelease(row)) || verdictScore < 80) {
    return false;
  }

  if (ageDays > 365 && !hasRecentHeroActivity(row) &&
    !(verdictScore >= 90 && hasStrongCriticEvidence(row) && evidenceReviewCount >= 50000)) return false;

  if (row.is_featured_manual && isHomepageHeroManualCandidate(row)) return true;

  if (ageDays >= 0 && ageDays <= 120 && row.header_image && verdictScore >= 85 && hasStrongCriticEvidence(row) && evidenceReviewCount >= 1000) return true;
  if (currentPlayers < 2000) {
    return false;
  }

  if (hasStrongCriticEvidence(row)) {
    return (ageDays <= 120 && verdictScore >= 82 && (evidenceReviewCount >= 10000 || momentum >= 0.04))
      || (ageDays <= 180 && verdictScore >= 84 && (momentum >= 0.03 || evidenceReviewCount >= 15000))
      || (ageDays <= 270 && verdictScore >= 85 && currentPlayers >= 3000 && evidenceReviewCount >= 20000)
      || (ageDays <= 365 && verdictScore >= 86 && currentPlayers >= 5000 && evidenceReviewCount >= 25000);
  }

  return (evidenceReviewCount >= 50000 && verdictScore >= 84 && (ageDays <= 365 || currentPlayers >= 1500))
    || (ageDays <= 240 && evidenceReviewCount >= 25000 && verdictScore >= 86)
    || (evidenceReviewCount >= 20000 && currentPlayers >= 3500 && verdictScore >= 84)
    || (ageDays <= 180 && evidenceReviewCount >= 10000 && currentPlayers >= 5000 && momentum >= 0.04 && verdictScore >= 83)
    || (ageDays <= 120 && hasBrowseTrendingSignal(row) && currentPlayers >= 10000 && momentum >= 0.08 && verdictScore >= 82)
    || (ageDays <= 90 && currentPlayers >= 8000 && momentum >= 0.07 && verdictScore >= 80);
}

export function getHomepageHeroScore(row: GameRow): number {
  const editorial = row.is_featured_manual ? 12 : 0;
  const verdict = Math.min(25, ((row.verdict_score ?? row.score ?? 0) / 100) * 25);
  const recentActivity = hasRecentHeroActivity(row);
  const momentum = recentActivity ? row.momentum ?? 0 : 0;
  const players = recentActivity ? row.current_players ?? 0 : 0;
  const evidenceReviewCount = getEvidenceReviewCount(row);
  const signalBoost = recentActivity && hasBrowseTrendingSignal(row) ? 6 : 0;
  const momentumBoost = Math.min(4, Math.max(0, momentum * 20));
  const playerBoost = Math.min(6, Math.log10(players + 1) * 1.8);
  const significance = signalBoost + momentumBoost + playerBoost;
  const ageDays = getHomepageHeroAgeDays(row);
  const freshness = ageDays < 120
    ? 20
    : ageDays < 240
      ? 14
      : ageDays < 365
        ? 10
        : ageDays < 730
          ? 6
          : ageDays < 1825
            ? 3
            : 0;
  const volume = Math.min(8, Math.log10(evidenceReviewCount + 1) * 2);
  const mediaQuality = row.header_image && row.header_image !== row.cover_image
    ? (/\/library_hero(?:_[^/]+)?\.|\/t_1080p\//i.test(row.header_image) ? 5 : 2)
    : 0;
  const independentRatingEvidence = hasStrongCriticEvidence(row) && evidenceReviewCount >= 1000;
  const lowPresencePenalty = !independentRatingEvidence && ageDays > 60 && players < 150 && momentum < 0.03 && evidenceReviewCount < 50000
    ? 16
    : !independentRatingEvidence && ageDays > 30 && players < 250 && momentum < 0.03 && evidenceReviewCount < 25000
      ? 10
      : 0;

  return editorial + verdict + significance + freshness + volume + mediaQuality - lowPresencePenalty;
}
