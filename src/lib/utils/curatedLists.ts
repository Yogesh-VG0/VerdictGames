import type { GameRow, ListRow } from "@/lib/supabase/types";
import { isPrimaryDiscoveryGame } from "@/lib/utils/discovery";
import { isQualityGame, isSurfaceReady } from "@/lib/utils/quality";
import {hasEarlyAccessSignal,hasKnownFullRelease} from './release-status';
import { ANNUAL_LIST_TARGET, editorialExclusion } from './editorial-eligibility.mjs';
import type { ReleaseTiming } from './release-timing';

type CuratedListDescriptor = Pick<ListRow, "is_system_managed" | "slug" | "tags">;

export function isAnnualEditorialList(list: CuratedListDescriptor & Partial<Pick<ListRow, 'owner_id'>>): boolean {
  return list.is_system_managed && !list.owner_id && /^most-wanted-\d{4}$/.test(list.slug);
}

export function editorialListTitle(list: CuratedListDescriptor & Pick<ListRow, "title">, qualified = ANNUAL_LIST_TARGET): string {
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
  if (list.is_system_managed && (editorialExclusion(list.slug, releaseTiming ? { ...row, releaseTiming } : row) || !isPrimaryDiscoveryGame(classified))) return false;
  if (isUpcomingSystemManagedList(list)) {
    return isUpcomingCuratedListGame(row)
      && isPrimaryDiscoveryGame(row)
      && isSurfaceReady(row, "calendar");
  }

  return isSurfaceReady(row, "curatedList")
    && (!list.is_system_managed || isQualityGame(classified, "curatedList"));
}
