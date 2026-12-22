import type { GameRow } from "@/lib/supabase/types";
import { normalizeTitle } from "@/lib/utils/slugify";
import { hasEarlyAccessSignal, hasKnownFullRelease } from './release-status';

const PACKAGING_SUFFIX_PATTERNS = [
  /(?:\s*[-–:]\s*)?game of the year edition$/i,
  /(?:\s*[-–:]\s*)?goty edition$/i,
  /(?:\s*[-–:]\s*)?complete edition$/i,
  /(?:\s*[-–:]\s*)?ultimate edition$/i,
  /(?:\s*[-–:]\s*)?definitive edition$/i,
  /(?:\s*[-–:]\s*)?enhanced edition$/i,
  /(?:\s*[-–:]\s*)?digital deluxe edition$/i,
  /(?:\s*[-–:]\s*)?deluxe edition$/i,
  /(?:\s*[-–:]\s*)?director'?s cut$/i,
  /(?:\s*[-–:]\s*)?anniversary edition$/i,
];

const TITLE_YEAR_DISAMBIGUATION_PATTERN = /\s*\((?:19|20)\d{2}\)$/i;

const ROMAN_NUMERAL_TOKENS: Record<string, string> = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
  vii: "7",
  viii: "8",
  ix: "9",
  x: "10",
  xi: "11",
  xii: "12",
  xiii: "13",
  xiv: "14",
  xv: "15",
  xvi: "16",
};

export const DEMO_SUFFIX = /\bdemo(?: version)?\s*$/i;
const SUPPLEMENTAL_TITLE_PATTERNS = [
  // A demo remains searchable by its own title. Do not rank the demo as
  // evidence that the full game has launched.
  DEMO_SUFFIX,
  /\bcollector['?]s bundle$/i,
  /\bseason pass\b/i,
  /\bexpansion pass\b/i,
  /\bsoundtrack\b/i,
  /\bartbook\b/i,
  /\bstarter pack\b/i,
  /\bbonus content\b/i,
  /\bcosmetic pack\b/i,
];

const SUPPLEMENTAL_DESCRIPTION_PATTERNS = [
  /\byou must own the main game\b/i,
  /\bthis content requires\b/i,
  /\bdownloadable content\b/i,
  /\bexpansion pack\b/i,
  /\bincludes the following dlc\b/i,
  /\bdigital deluxe edition allows access\b/i,
  /\bbase game\s*\+\s*(digital deluxe|season pass|art book|soundtrack)\b/i,
  /\bdigital art book\b/i,
  /\bextra bgm pack\b/i,
  /\bseason pass\b/i,
  /\bsecond and final expansion\b/i,
  /\bmissing link in the main story\b/i,
  /\bbonuses will be given to those who purchase\b/i,
  /\bcontent can be downloaded from the store\b/i,
];

const GENERIC_DESCRIPTION_SUBJECTS = new Set([
  "the game",
  "this game",
  "the player",
  "players",
  "it",
  "you",
]);

function stripPackagingSuffix(title: string): string {
  let stripped = title.trim();
  let changed = true;

  while (changed) {
    changed = false;
    for (const pattern of PACKAGING_SUFFIX_PATTERNS) {
      const next = stripped.replace(pattern, "").trim();
      if (next !== stripped) {
        stripped = next;
        changed = true;
      }
    }
  }

  return stripped;
}

function stripTitleDisambiguationYear(title: string): string {
  return title.replace(TITLE_YEAR_DISAMBIGUATION_PATTERN, "").trim();
}

export function isPackagingEditionTitle(title: string): boolean {
  return PACKAGING_SUFFIX_PATTERNS.some((pattern) => pattern.test(title));
}

export function hasTitleDisambiguationYearSuffix(title: string): boolean {
  return TITLE_YEAR_DISAMBIGUATION_PATTERN.test(title);
}

export function getDiscoveryCanonicalTitle(title: string): string {
  return normalizeTitle(stripTitleDisambiguationYear(stripPackagingSuffix(title)));
}

function getDescriptionMatchCanonicalTitle(title: string): string {
  return normalizeTitle(
    stripTitleDisambiguationYear(stripPackagingSuffix(title)).replace(
      /\b(ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi)\b/gi,
      (token) => ROMAN_NUMERAL_TOKENS[token.toLowerCase()] ?? token,
    ),
  );
}

export function hasSupplementalDescription(description?: string | null): boolean {
  if (!description) {
    return false;
  }

  return SUPPLEMENTAL_DESCRIPTION_PATTERNS.some((pattern) => pattern.test(description));
}

function extractLeadingDescriptionSubject(description: string): string | null {
  const firstSentence = description.trim().split(/[.!?]/, 1)[0]?.trim();
  if (!firstSentence) {
    return null;
  }

  const match = firstSentence.match(/^["“'‘]?([^.!?]{2,100}?)\s+(?:is|was|are)\b/);
  if (!match) {
    return null;
  }

  const candidate = match[1].replace(/^["“'‘]+|["”'’]+$/g, "").trim();
  if (!candidate) {
    return null;
  }

  if (GENERIC_DESCRIPTION_SUBJECTS.has(candidate.toLowerCase())) {
    return null;
  }

  const words = candidate.split(/\s+/).filter(Boolean);
  if (words.length < 2 && !/\d/.test(candidate) && !/[-:]/.test(candidate)) {
    return null;
  }

  return candidate;
}

function hasMismatchedDescriptionTitle(title: string, description?: string | null): boolean {
  if (!description) {
    return false;
  }

  const subject = extractLeadingDescriptionSubject(description);
  if (!subject) {
    return false;
  }

  return getDescriptionMatchCanonicalTitle(subject) !== getDescriptionMatchCanonicalTitle(title);
}

export function isPrimaryDiscoveryGame(row: Pick<GameRow, "title" | "description">): boolean {
  if (isPackagingEditionTitle(row.title)) {
    return false;
  }

  if (SUPPLEMENTAL_TITLE_PATTERNS.some((pattern) => pattern.test(row.title))) {
    return false;
  }

  return !hasSupplementalDescription(row.description);
}

export function sanitizeDiscoveryDescription(
  row: Pick<GameRow, "title" | "description" | "igdb_summary" | "wikipedia_excerpt">
    & Partial<Pick<GameRow, "release_status" | "release_date" | "steam_app_id" | "steam_total_count"
      | "is_provisional" | "verdict_label" | "tags" | "genres" | "id" | "slug">>,
  today = new Date().toISOString().slice(0, 10),
): string {
  const candidates = [reviewedGameMetadata(row).description ?? row.description, row.igdb_summary, row.wikipedia_excerpt]
    .map((value) => typeof value === "string" ? value.trim() : "")
    .filter((candidate) => candidate && !hasSupplementalDescription(candidate)
      && !hasMismatchedDescriptionTitle(row.title, candidate));

  const hasUpcomingLead = (candidate: string) => /^[^.!?]{1,100}\s+is (?:an upcoming|a forthcoming)\b/i.test(candidate);
  if (hasKnownFullRelease(row)) {
    return candidates.find((candidate) => !hasUpcomingLead(candidate)) ?? "";
  }

  // Steam reviews show playability, which can include Early Access. Use that
  // evidence only to avoid repeating stale overview copy on legacy rows.
  const hasLegacyPlayabilityEvidence = !row.release_status && row.is_provisional === false
    && row.verdict_label !== "COMING SOON"
    && !!row.release_date && /^\d{4}-\d{2}-\d{2}$/.test(row.release_date)
    && row.release_date < today
    && (row.steam_app_id ?? 0) > 0 && (row.steam_total_count ?? 0) > 0
    && !hasEarlyAccessSignal(row);
  const preferred = candidates[0];
  if (hasLegacyPlayabilityEvidence && preferred && hasUpcomingLead(preferred)) {
    const subject = extractLeadingDescriptionSubject(preferred);
    if (subject && getDescriptionMatchCanonicalTitle(subject) === getDescriptionMatchCanonicalTitle(row.title)) {
      return candidates.find((candidate) => !hasUpcomingLead(candidate)) ?? "";
    }
  }

  return preferred ?? "";
}
import { reviewedGameMetadata } from './reviewed-game-metadata.mjs';
