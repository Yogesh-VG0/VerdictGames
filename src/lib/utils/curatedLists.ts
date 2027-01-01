import type { GameRow, ListRow } from "@/lib/supabase/types";
import { isPrimaryDiscoveryGame } from "@/lib/utils/discovery";
import { isQualityGame, isSurfaceReady } from "@/lib/utils/quality";
import {hasEarlyAccessSignal,hasKnownFullRelease} from './release-status';
import { ANNUAL_LIST_TARGET, editorialExclusion, isEditorialCore, RETIRED_COLLECTIONS } from './editorial-eligibility.mjs';
import type { ReleaseTiming } from './release-timing';

// One clear purpose per collection, in display order. Stored rows keep their
// own wording as a fallback for collections that are not listed here.
const COLLECTIONS: ReadonlyArray<readonly [slug: string, title: string, description: string]> = [
  ['top-open-world-adventures', 'Open worlds to get lost in', 'Big maps, real discovery and stories that reward wandering off the path.'],
  ['best-action-rpgs', 'Action RPG essentials', 'Fast combat and deep character building, from Elden Ring to Hades.'],
  ['best-single-player-rpgs', 'Great recent RPGs', 'Standout solo role-playing games, mostly from the last four years.'],
  ['best-story-driven-adventures', 'Games with unforgettable stories', 'Narrative adventures you will still be thinking about next week.'],
  ['best-co-op-games', 'Best games to play together', 'Built for two or more players on the same side, online or on one sofa.'],
  ['best-competitive-multiplayer', 'Competitive multiplayer', 'Ranked ladders and busy servers, led by the games people are playing now.'],
  ['best-horror-games', 'Horror essentials', 'Survival and psychological horror that earns its scares.'],
  ['best-strategy-games', 'Strategy and builders', 'Empires, factories, colonies and tactics for players who like to plan.'],
  ['best-roguelikes-roguelites', 'Roguelikes for one more run', 'Action, cards and dungeons where every attempt is different.'],
  ['best-platformers', 'Platformers that feel great', 'Precise jumps and inventive levels, in 2D and 3D.'],
  ['essential-metroidvanias', 'Essential metroidvanias', 'Connected maps that open up as you gain new abilities.'],
  ['cozy-games-to-unwind', 'Cozy games to unwind with', 'Farming, tidying, exploring and building at your own pace.'],
  ['sci-fi-epics', 'Science fiction epics', 'Space, cyberpunk and strange futures with a story to tell.'],
  ['puzzle-adventures', 'Puzzle adventures', 'Strange places to explore and clever problems to solve.'],
  ['best-indie-under-20-hours', 'Great indies you can finish', 'Acclaimed independent games with a main story under 20 hours.'],
  ['hidden-indie-gems', 'Hidden gems', 'Highly rated games that fewer than 500 people have reviewed.'],
  ['critics-and-players-2026', 'The best of 2026', 'Full releases that both critics and players scored 80 or higher.'],
];
const collection = (slug: string) => COLLECTIONS.find(([key]) => key === slug);
export const retiredCollection = (slug: string): string | undefined =>
  Object.hasOwn(RETIRED_COLLECTIONS, slug) ? (RETIRED_COLLECTIONS as Record<string, string>)[slug] : undefined;
export function collectionDescription(list: CuratedListDescriptor & Partial<Pick<ListRow, 'owner_id'>>): string | undefined {
  return list.is_system_managed && !list.owner_id ? collection(list.slug)?.[2] : undefined;
}
/** Upcoming lists first, then the editorial order, then everything else. */
export function collectionPosition(list: CuratedListDescriptor): number {
  if (!list.is_system_managed) return COLLECTIONS.length + 1;
  if (/^most-wanted-\d{4}$/.test(list.slug)) return -1;
  const index = COLLECTIONS.findIndex(([slug]) => slug === list.slug);
  return index < 0 ? COLLECTIONS.length : index;
}

type CuratedListDescriptor = Pick<ListRow, "is_system_managed" | "slug" | "tags">;

export function isAnnualEditorialList(list: CuratedListDescriptor & Partial<Pick<ListRow, 'owner_id'>>): boolean {
  return list.is_system_managed && !list.owner_id && /^most-wanted-\d{4}$/.test(list.slug);
}

export function editorialListTitle(list: CuratedListDescriptor & Pick<ListRow, "title"> & Partial<Pick<ListRow, 'owner_id'>>, qualified = ANNUAL_LIST_TARGET): string {
  const copy = list.is_system_managed && !list.owner_id && collection(list.slug);
  if (copy) return copy[1];
  const annual = /^most-wanted-(\d{4})$/.exec(list.slug);
  const currentYear = new Date().getUTCFullYear();
  return isAnnualEditorialList(list) && annual && (Number(annual[1]) < currentYear || qualified < ANNUAL_LIST_TARGET)
    ? `${list.title} (archive)`
    : list.title;
}

const UPCOMING_RELEASE_STATUSES = new Set(["announced", "coming_soon", "upcoming", "tba"]);

export function isUpcomingSystemManagedList(list: CuratedListDescriptor): boolean {
  return Boolean(
    list.is_system_managed
      && (list.slug.startsWith("most-wanted-") || (list.tags ?? []).some((tag) => tag.toLowerCase() === "upcoming"))
  );
}

export function isUpcomingCuratedListGame(row: GameRow): boolean {
  if(hasKnownFullRelease(row))return false;
  if(hasEarlyAccessSignal(row))return true;
  const today = new Date().toISOString().slice(0, 10);
  const releaseStatus = String(row.release_status ?? "").toLowerCase();
  if (["cancelled", "canceled", "delisted"].includes(releaseStatus)) return false;

  return Boolean(
    (row.release_date && row.release_date > today)
      || row.verdict_label === "COMING SOON"
      || row.is_provisional
      || UPCOMING_RELEASE_STATUSES.has(releaseStatus)
  );
}

// These verified base products describe later optional additions. Remove
// only that clause from the classification input. Keep the original row
// for public safety checks, display, scoring, and every other surface.
export function curatedClassificationRow(row: GameRow): GameRow {
  if (!row.description) return row;
  const clause = row.slug === 'sonic-racing-crossworlds' && row.steam_app_id === 2486820 && row.rawg_id === 1004514
    ? /guest characters from other franchises appear via downloadable content\./i
    : row.slug === 'f1-25' && row.steam_app_id === 3059520 && row.rawg_id === 1004192
      ? /2026 season set to be released as post-launch downloadable content\./i
      : null;
  if (!clause || !clause.test(row.description)) return row;
  return { ...row, description: row.description.replace(clause, '') };
}

export function passesCuratedListSelection(list: CuratedListDescriptor, row: GameRow, releaseTiming?: ReleaseTiming): boolean {
  const classified = list.is_system_managed ? curatedClassificationRow(row) : row;
  // An editor's core pick may be a definitive edition or a console exclusive.
  // It still needs artwork, a description, a score and public visibility.
  const core = list.is_system_managed && isEditorialCore(list.slug, row.slug);
  if (list.is_system_managed && (editorialExclusion(list.slug, releaseTiming ? { ...row, releaseTiming } : row) || !core && !isPrimaryDiscoveryGame(classified))) return false;
  if (isUpcomingSystemManagedList(list)) {
    return isUpcomingCuratedListGame(row)
      && isPrimaryDiscoveryGame(row)
      && isSurfaceReady(row, "calendar");
  }

  return isSurfaceReady(row, "curatedList")
    && (!list.is_system_managed || core || isQualityGame(classified, "curatedList"));
}
